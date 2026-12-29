// Autopilot (#33): the user picks tickets in the panel and agflow does them one after another, in the order of
// their dependencies ("Depends on #n" / "Depende de #n" in the body): plan (when there is no plan yet), build,
// the model review, merge into the integration branch. The daemon drives the queue, not a model: no tokens are
// spent waiting, and the run is kept in the store, so a restart leaves it paused, not lost.
//
// A run stops as a whole when the quota of every pool that can build is under the user's reserve, or the user
// pauses it. A single ticket stops (waits for the user) when it is sensitive or high risk (after its plan), its
// worker gets stuck, its review is not approved, it runs too long, or its screens wait for the user's look; the
// tickets that depend on it wait too, and the rest go on. Never publishes to the release branch.

import { randomUUID } from "node:crypto";
import { standing, type Estimate } from "../shared/balancer.ts";
import type { AutopilotItem, AutopilotNotice, AutopilotOptions, AutopilotRun, ItemState, PoolLow, Preflight, WaitReason } from "../shared/autopilot.ts";
import type { Pool, QuotaSnapshot } from "../shared/types.ts";

export type { AutopilotItem, AutopilotOptions, AutopilotRun, ItemState, Preflight, ScreensChoice } from "../shared/autopilot.ts";

/** Pools a worker can build with (Antigravity's Claude runs sandboxed: it plans and reviews, never builds). */
export const BUILD_POOLS: readonly Pool[] = ["agy:gemini", "claude-code"];
const POOLS: readonly Pool[] = ["agy:gemini", "agy:claude", "claude-code"];

/** What the autopilot needs from the rest of the daemon (fakes in the tests). */
export interface AutopilotOps {
  /** A ticket's title, body and state on the board. */
  show(project: string, ticket: number): Promise<{ title: string; body?: string; state: string }>;
  /** Tickets merged into the integration branch, not yet published. */
  merged(project: string): Promise<number[]>;
  hasPlan(project: string, ticket: number): boolean;
  estimate(project: string, ticket: number): Promise<Estimate | undefined>;
  quota(): QuotaSnapshot[];
  /** Starts a planner; `done` gets its plan, or undefined when it gave none. Returns the session id. */
  plan(project: string, ticket: number, reserve: AutopilotOptions["reserve"], done: (plan: string | undefined) => void): Promise<string>;
  /** Takes the ticket and starts its worker (which opens the PR, gets the model review and merges). Returns the session id. */
  build(project: string, ticket: number, opts: { userLook: boolean; reserve: AutopilotOptions["reserve"]; run: string }): Promise<string>;
  /**
   * Has the open PR of an earlier worker reviewed again, with nothing built again. False when it cannot be
   * (no open PR, or its session does not reopen): then a new worker goes on with the ticket.
   */
  review(project: string, ticket: number, session: string, opts: { userLook: boolean }): Promise<boolean>;
  /** Whether that worker's PR waits for the user's look now. */
  waitsForLook(session: string): boolean;
  /** The user's look, done from the run's list: the worker merges. */
  accept(session: string): Promise<void>;
  close(session: string): Promise<void>;
  notify(notice: AutopilotNotice): void;
  /** The run ended with merges: bring the main folder (and the develop site) up to date. */
  sync?(project: string): void;
  save(run: AutopilotRun): void;
  load(): AutopilotRun[];
}

/** The tickets a ticket's body says it depends on: lines like "Depende de #1, #2" or "Depends on: #3". */
export function parseDeps(body: string | undefined): number[] {
  const out = new Set<number>();
  for (const match of (body ?? "").matchAll(/^\s*(?:depende de|depends on|blocked by)\b[^\n]*$/gim)) {
    for (const n of match[0].matchAll(/#(\d+)/g)) out.add(Number(n[1]));
  }
  return [...out].sort((a, b) => a - b);
}

/** Ticket numbers in dependency order (Kahn), or the tickets caught in a cycle. Deps outside `deps` are ignored. */
export function dependencyOrder(deps: Map<number, number[]>): { order: number[] } | { cycle: number[] } {
  const left = new Map([...deps].map(([n, d]) => [n, d.filter((x) => deps.has(x) && x !== n)]));
  const order: number[] = [];
  while (left.size) {
    const ready = [...left].filter(([, d]) => d.every((x) => !left.has(x))).map(([n]) => n).sort((a, b) => a - b);
    if (!ready.length) return { cycle: [...left.keys()].sort((a, b) => a - b) };
    for (const n of ready) {
      order.push(n);
      left.delete(n);
    }
  }
  return { order };
}

/** States a ticket can have on a board once it is merged (local board) or closed (GitHub). */
export const DONE_STATES = new Set(["in-develop", "done", "closed", "published", "merged"]);

export class Autopilot {
  private readonly runs = new Map<string, AutopilotRun>();
  private readonly busy = new Set<string>();

  constructor(private readonly ops: AutopilotOps) {
    for (const run of ops.load()) {
      // The sessions of a run that was going when the daemon stopped are gone: it waits for the user.
      if (run.state === "running") {
        run.state = "paused";
        run.pause = { reason: "restart" };
        run.updatedAt = new Date().toISOString();
        ops.save(run);
      }
      this.runs.set(run.id, run);
    }
  }

  /** The project's current run (running, paused, or done but with screens left to look at), if any. */
  current(project: string): AutopilotRun | undefined {
    return [...this.runs.values()]
      .filter((r) => r.project === project && r.state !== "stopped")
      .filter((r) => r.state !== "done" || r.items.some((i) => i.lookLater && !i.looked))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  }

  /** The run holding a ticket: tickets in a live run are the autopilot's, not for a hand-started plan or run. */
  holder(project: string, ticket: number): AutopilotRun | undefined {
    const run = this.current(project);
    if (!run || run.state === "done") return undefined;
    return run.items.some((i) => i.ticket === ticket && i.state !== "merged") ? run : undefined;
  }

  get(id: string): AutopilotRun {
    const run = this.runs.get(id);
    if (!run) throw new Error(`no autopilot run ${id}`);
    return run;
  }

  /** What a run of these tickets would do: order, open dependencies left out, cycles. */
  async preflight(project: string, tickets: number[]): Promise<Preflight> {
    const deps = new Map<number, number[]>();
    for (const n of tickets) deps.set(n, parseDeps((await this.ops.show(project, n)).body));
    const missing: Record<number, number[]> = {};
    const merged = new Set(await this.ops.merged(project));
    for (const [n, d] of deps) {
      for (const dep of d) {
        if (deps.has(dep) || merged.has(dep)) continue;
        const state = await this.ops.show(project, dep).then((t) => t.state, () => "unknown");
        if (!DONE_STATES.has(state)) (missing[n] ??= []).push(dep);
      }
    }
    const sorted = dependencyOrder(deps);
    return "cycle" in sorted ? { order: [], missing, cycle: sorted.cycle } : { order: sorted.order, missing };
  }

  /** Starts a run. Refused while the project has another live run, when a picked ticket's dependency is open and not picked, or on a cycle. */
  async start(project: string, tickets: number[], options: AutopilotOptions): Promise<AutopilotRun> {
    const live = this.current(project);
    if (live && live.state !== "done") throw new Error(`${project} already has an autopilot run (${live.state}); stop it first`);
    if (!tickets.length) throw new Error("pick at least one ticket");
    const check = await this.preflight(project, [...new Set(tickets)]);
    if (check.cycle) throw new Error(`these tickets depend on each other in a circle: ${check.cycle.map((n) => `#${n}`).join(", ")}`);
    const open = Object.entries(check.missing);
    if (open.length) {
      throw new Error(`open dependencies not picked: ${open.map(([n, d]) => `#${n} needs ${d.map((x) => `#${x}`).join(", ")}`).join("; ")}`);
    }
    const items: AutopilotItem[] = [];
    for (const n of check.order) {
      const ticket = await this.ops.show(project, n);
      items.push({ ticket: n, title: ticket.title, deps: parseDeps(ticket.body), state: "queued" });
    }
    const now = new Date().toISOString();
    const run: AutopilotRun = { id: randomUUID().slice(0, 8), project, state: "running", options, items, createdAt: now, updatedAt: now };
    this.runs.set(run.id, run);
    this.save(run);
    await this.advance(run.id);
    return run;
  }

  async pause(id: string): Promise<AutopilotRun> {
    const run = this.get(id);
    if (run.state === "running") {
      run.state = "paused";
      run.pause = { reason: "user" };
      this.save(run);
    }
    return run;
  }

  /** Goes on with a paused run. `reserve` replaces the stop line (the user chose to go on past it). */
  async resume(id: string, reserve?: AutopilotOptions["reserve"]): Promise<AutopilotRun> {
    const run = this.get(id);
    if (run.state !== "paused") return run;
    if (reserve) run.options.reserve = reserve;
    // After a restart, where each ticket was left: merged ones are done, the rest wait for the user.
    if (run.pause?.reason === "restart") {
      const merged = new Set(await this.ops.merged(run.project));
      for (const item of run.items) {
        if (merged.has(item.ticket) && item.state !== "merged") this.set(item, "merged");
        else if (["planning", "building", "your-look"].includes(item.state)) {
          this.set(item, "waiting", "restart");
        }
      }
    }
    run.state = "running";
    delete run.pause;
    this.save(run);
    await this.advance(id);
    return run;
  }

  /** Stops the run: the ticket being worked on keeps its session (the user decides), nothing new starts. */
  async stop(id: string): Promise<AutopilotRun> {
    const run = this.get(id);
    run.state = "stopped";
    delete run.pause;
    this.save(run);
    return run;
  }

  /** Tickets of the run that need this one (directly or through others) and are not merged yet. */
  dependents(id: string, ticket: number): number[] {
    const run = this.get(id);
    const out = new Set<number>();
    let grew = true;
    while (grew) {
      grew = false;
      for (const item of run.items) {
        if (item.state === "merged" || out.has(item.ticket)) continue;
        if (item.deps.some((d) => d === ticket || out.has(d))) {
          out.add(item.ticket);
          grew = true;
        }
      }
    }
    return [...out].sort((a, b) => a - b);
  }

  /**
   * Takes tickets out of the run: they are free again for a hand-started plan or run. A ticket that others in the
   * run need goes only with them (`withDependents`), so none is left waiting for a ticket that will not come.
   */
  async remove(id: string, ticket: number, withDependents = false): Promise<AutopilotRun> {
    const run = this.get(id);
    const item = run.items.find((i) => i.ticket === ticket);
    if (!item) throw new Error(`#${ticket} is not in this run`);
    if (item.state === "merged") throw new Error(`#${ticket} is already merged`);
    const needed = this.dependents(id, ticket);
    if (needed.length && !withDependents) {
      throw new Error(`#${ticket} is needed by ${needed.map((n) => `#${n}`).join(", ")}: take them out too, or keep it`);
    }
    for (const n of [ticket, ...needed]) {
      const gone = run.items.find((i) => i.ticket === n);
      if (gone?.session) void this.ops.close(gone.session).catch(() => {});
    }
    const out = new Set([ticket, ...needed]);
    run.items = run.items.filter((i) => !out.has(i.ticket));
    this.save(run);
    await this.advance(id);
    return run;
  }

  /** The user's answer on one ticket: build it (after its plan), retry it, or look at its screens after the run. */
  async act(id: string, ticket: number, action: "build" | "retry" | "later" | "looked"): Promise<AutopilotRun> {
    const run = this.get(id);
    const item = run.items.find((i) => i.ticket === ticket);
    if (!item) throw new Error(`#${ticket} is not in this run`);
    if (action === "build") {
      if (item.state !== "approve") throw new Error(`#${ticket} is not waiting to be built`);
      this.set(item, "queued");
      item.approved = true;
    } else if (action === "retry") {
      if (item.state !== "waiting") throw new Error(`#${ticket} is not waiting for you`);
      // Merged by hand meanwhile: done, not to be built again.
      const merged = (await this.ops.merged(run.project)).includes(ticket);
      // Asking the board takes seconds: a second tap, or the session's own end, may have got here first.
      if (item.state !== "waiting") return run;
      if (merged) {
        this.set(item, "merged");
        await this.letGo(item);
        this.save(run);
        await this.advance(id);
        return run;
      }
      // Only the review failed, not the work: the same worker's PR is reviewed again. A review that asked for changes needs a worker.
      if (item.reason === "no-review" && item.session) item.reviewAgain = true;
      else await this.letGo(item);
      this.set(item, "queued");
    } else if (action === "later") {
      if (item.state !== "your-look" || !item.session) throw new Error(`#${ticket} is not waiting for your look`);
      item.lookLater = true;
      this.set(item, "building");
      await this.ops.accept(item.session);
    } else if (action === "looked") {
      item.looked = "ok";
    }
    this.save(run);
    await this.advance(id);
    return run;
  }

  /**
   * The user looked at a merged ticket's screens after the run and asked for changes: the new ticket
   * (already on the board) joins the run, which goes on if it had finished.
   */
  async addFix(id: string, ticket: number, fix: number, title: string): Promise<AutopilotRun> {
    const run = this.get(id);
    const item = run.items.find((i) => i.ticket === ticket);
    if (!item) throw new Error(`#${ticket} is not in this run`);
    if (item.state !== "merged" || !item.lookLater || item.looked) throw new Error(`#${ticket} is not waiting for your look`);
    if (run.state === "stopped") throw new Error("this run is stopped");
    item.looked = { fix };
    run.items.push({ ticket: fix, title, deps: [], state: "queued" });
    if (run.state === "done") run.state = "running";
    this.save(run);
    await this.advance(id);
    return run;
  }

  /** A session the autopilot started ended its turn, closed or failed (from the daemon's parent notices). */
  async sessionEvent(sessionId: string, what: "turn-end" | "closed" | "failed", why = ""): Promise<void> {
    const found = this.bySession(sessionId);
    if (!found) return;
    const { run, item } = found;
    // One that waits for the user can still be merged by its worker, when the user went on with it by hand.
    if (item.state !== "building" && item.state !== "your-look" && item.state !== "waiting") return;
    const before = item.state;
    const merged = (await this.ops.merged(run.project)).includes(item.ticket);
    // Asking the board takes seconds: the user may have moved the ticket on meanwhile, and this end is old news.
    if (item.session !== sessionId) return;
    if (merged) {
      this.set(item, "merged");
      delete item.session;
      void this.ops.close(sessionId).catch(() => {});
    } else if (before === "waiting" || item.state !== before) {
      return;
    } else if (what === "turn-end" && this.ops.waitsForLook(sessionId)) {
      this.set(item, "your-look");
      this.tell(run, "look", item);
    } else {
      const note = (why.trim() || `its worker ${what === "turn-end" ? "stopped before the merge" : what}`).replace(/[:.]? *tell the user\b.*$/i, "");
      this.set(item, "waiting", waitReason(note), note);
      this.tell(run, "needs-you", item);
    }
    this.save(run);
    await this.advance(run.id);
  }

  /** Starts the next step of a running run: one ticket at a time, the first whose dependencies are merged. */
  async advance(id: string): Promise<void> {
    if (this.busy.has(id)) return;
    this.busy.add(id);
    try {
      await this.step(this.get(id));
    } finally {
      this.busy.delete(id);
    }
  }

  private async step(run: AutopilotRun): Promise<void> {
    if (run.state !== "running") return;
    // One ticket at a time: wait while one is being planned or built.
    if (run.items.some((i) => i.state === "planning" || i.state === "building")) return;
    const done = new Set(run.items.filter((i) => i.state === "merged").map((i) => i.ticket));
    const inRun = new Set(run.items.map((i) => i.ticket));
    const next = run.items.find((i) => i.state === "queued" && i.deps.every((d) => done.has(d) || !inRun.has(d)));
    if (!next) {
      if (!run.items.some((i) => i.state === "queued" || i.state === "your-look" || i.state === "approve" || i.state === "waiting")) {
        run.state = "done";
        this.save(run);
        const merged = run.items.filter((i) => i.state === "merged").length;
        const look = run.items.filter((i) => i.lookLater && !i.looked).length;
        this.ops.notify({ kind: "done", project: run.project, run: run.id, merged, total: run.items.length, toLook: look });
        if (merged) this.ops.sync?.(run.project);
      }
      return;
    }
    const low = this.quotaStop(run);
    if (low) {
      run.state = "paused";
      run.pause = { reason: "quota", pools: low };
      this.save(run);
      this.ops.notify({ kind: "paused-quota", project: run.project, run: run.id, pools: low });
      return;
    }
    try {
      if (!this.ops.hasPlan(run.project, next.ticket)) {
        this.set(next, "planning");
        this.save(run);
        next.session = await this.ops.plan(run.project, next.ticket, run.options.reserve, (plan) => void this.planned(run.id, next.ticket, plan));
        this.save(run);
        return;
      }
      const estimate = await this.ops.estimate(run.project, next.ticket);
      if ((estimate?.sensitive || estimate?.risk === "high") && !next.approved) {
        this.set(next, "approve", estimate.sensitive ? "sensitive" : "high-risk");
        this.save(run);
        this.tell(run, "approve", next);
        await this.step(run);
        return;
      }
      this.set(next, "building");
      this.save(run);
      if (next.reviewAgain && next.session) {
        delete next.reviewAgain;
        if (await this.ops.review(run.project, next.ticket, next.session, { userLook: run.options.screens === "each" && !next.lookLater })) {
          this.save(run);
          // It may wait for the user again already (no model could review it): go on with the others.
          await this.step(run);
          return;
        }
        await this.letGo(next);
      }
      next.session = await this.ops.build(run.project, next.ticket, { userLook: run.options.screens === "each", reserve: run.options.reserve, run: run.id });
      if (run.options.screens === "end" && touchesScreens(estimate)) next.lookLater = true;
      this.save(run);
    } catch (error) {
      this.set(next, "waiting", "start-failed", error instanceof Error ? error.message : String(error));
      this.save(run);
      this.tell(run, "needs-you", next);
      await this.step(run);
    }
  }

  private async planned(id: string, ticket: number, plan: string | undefined): Promise<void> {
    const run = this.get(id);
    const item = run.items.find((i) => i.ticket === ticket);
    if (!item || item.state !== "planning") return;
    delete item.session;
    if (!plan) this.set(item, "waiting", "no-plan");
    else if (/^\s*NEEDS USER:/i.test(plan)) this.set(item, "waiting", "needs-user");
    else this.set(item, "queued");
    if ((item.state as ItemState) === "waiting") this.tell(run, "needs-you", item);
    this.save(run);
    await this.advance(id);
  }

  /** The pools that build, when all of them are under the user's stop line (the run must pause); else undefined. */
  private quotaStop(run: AutopilotRun): PoolLow[] | undefined {
    const quota = this.ops.quota();
    const low: PoolLow[] = [];
    for (const pool of BUILD_POOLS) {
      const left = standing(pool, quota).available;
      const line = run.options.reserve[pool] ?? 0;
      if (left === undefined || left >= line) return undefined;
      low.push({ pool, left, line });
    }
    return low;
  }

  private bySession(sessionId: string): { run: AutopilotRun; item: AutopilotItem } | undefined {
    for (const run of this.runs.values()) {
      const item = run.items.find((i) => i.session === sessionId);
      if (item) return { run, item };
    }
    return undefined;
  }

  /** Closes a ticket's session, so its folder is free for the worker that goes on with it. */
  private async letGo(item: AutopilotItem): Promise<void> {
    const session = item.session;
    delete item.session;
    if (session) await this.ops.close(session).catch(() => {});
  }

  private set(item: AutopilotItem, state: ItemState, reason?: WaitReason, note?: string): void {
    item.state = state;
    item.since = new Date().toISOString();
    if (reason) item.reason = reason;
    else delete item.reason;
    if (note) item.note = note;
    else delete item.note;
  }

  private save(run: AutopilotRun): void {
    run.updatedAt = new Date().toISOString();
    this.ops.save(run);
  }

  private tell(run: AutopilotRun, kind: "needs-you" | "look" | "approve", item: AutopilotItem): void {
    this.ops.notify({ kind, project: run.project, run: run.id, ticket: item.ticket, title: item.title });
  }
}

/** Why a worker's ticket waits, from what agflow told about its turn (the daemon's notices, in English). */
export function waitReason(note: string): WaitReason {
  if (/escalation/i.test(note)) return "stuck";
  if (/question for the user|only the user/i.test(note)) return "question";
  if (/still has review findings/i.test(note)) return "review";
  if (/review/i.test(note)) return "no-review";
  if (/in reserve/i.test(note)) return "quota";
  return "stopped";
}

/** Whether a ticket's estimate says it touches screens (its look can wait for the end of the run). */
export function touchesScreens(estimate: Estimate | undefined): boolean {
  return (estimate?.areas ?? []).some((a) => /^(frontend|ui|ux|screens?|views?|css|design|web)$/i.test(a));
}

export { POOLS as AUTOPILOT_POOLS };
