import { describe, expect, test } from "bun:test";
import { Autopilot, dependencyOrder, parseDeps, type AutopilotOps, type AutopilotRun, waitReason } from "../src/daemon/autopilot.ts";
import type { Estimate } from "../src/shared/balancer.ts";
import type { QuotaSnapshot } from "../src/shared/types.ts";

const RESERVE = { "agy:gemini": 0.25, "agy:claude": 0.25, "claude-code": 0.25 };

/** A fake daemon: tickets with bodies, a board that merges what the test says, sessions that only record. */
function fake(tickets: Record<number, { body?: string; state?: string; estimate?: Estimate; plan?: boolean }>) {
  const merged = new Set<number>();
  const calls: string[] = [];
  const plans = new Map<number, (plan: string | undefined) => void>();
  const notices: string[] = [];
  let saved: AutopilotRun[] = [];
  let quota: QuotaSnapshot[] = [];
  let look = new Set<string>();
  let n = 0;
  let canReview = true;
  const ops: AutopilotOps = {
    show: async (_p, t) => {
      const ticket = tickets[t];
      if (!ticket) throw new Error(`no #${t}`);
      return { title: `T${t}`, body: ticket.body, state: ticket.state ?? "todo" };
    },
    merged: async () => [...merged],
    hasPlan: (_p, t) => !!tickets[t]?.plan,
    estimate: async (_p, t) => tickets[t]?.estimate,
    quota: () => quota,
    plan: async (_p, t, _r, done) => {
      calls.push(`plan #${t}`);
      plans.set(t, (plan) => {
        if (plan && !plan.startsWith("NEEDS USER")) tickets[t]!.plan = true;
        done(plan);
      });
      return `s${++n}`;
    },
    build: async (_p, t, opts) => {
      calls.push(`build #${t}${opts.userLook ? " (look)" : ""}`);
      return `s${++n}`;
    },
    review: async (_p, t, id) => {
      calls.push(`review #${t} ${id}`);
      return canReview;
    },
    waitsForLook: (id) => look.has(id),
    accept: async (id) => void calls.push(`accept ${id}`),
    close: async (id) => void calls.push(`close ${id}`),
    sync: (p) => void calls.push(`sync ${p}`),
    notify: (m) => void notices.push(m.kind === "done" ? `done ${m.merged}/${m.total}` : m.kind === "paused-quota" ? "paused-quota" : `${m.kind} #${m.ticket}`),
    save: (run) => {
      saved = [...saved.filter((r) => r.id !== run.id), structuredClone(run)];
    },
    load: () => saved,
  };
  return {
    ops,
    calls,
    notices,
    merge: (t: number) => merged.add(t),
    finishPlan: (t: number, plan = "the plan") => plans.get(t)!(plan),
    setQuota: (q: QuotaSnapshot[]) => (quota = q),
    setLook: (ids: string[]) => (look = new Set(ids)),
    saved: () => saved,
    noReview: () => (canReview = false),
  };
}

const item = (run: AutopilotRun, t: number) => run.items.find((i) => i.ticket === t)!;

describe("dependencies", () => {
  test("parseDeps reads Spanish and English lines", () => {
    expect(parseDeps("Qué: x\n\nDepende de #1, #2")).toEqual([1, 2]);
    expect(parseDeps("Depends on: #3\nblocked by #1")).toEqual([1, 3]);
    expect(parseDeps("mentions #4 elsewhere")).toEqual([]);
  });

  test("dependencyOrder sorts, and finds a circle", () => {
    expect(dependencyOrder(new Map([[3, [1, 2]], [2, [1]], [1, []], [4, [9]]]))).toEqual({ order: [1, 4, 2, 3] });
    expect(dependencyOrder(new Map([[1, [2]], [2, [1]], [3, []]]))).toEqual({ cycle: [1, 2] });
  });
});

describe("autopilot", () => {
  test("one ticket at a time, in dependency order: plan first, then build, merged goes to the next", async () => {
    const f = fake({ 1: {}, 2: { body: "Depende de #1", plan: true }, 3: { plan: true } });
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [2, 1, 3], { screens: "each", reserve: RESERVE });
    expect(run.items.map((i) => i.ticket)).toEqual([1, 3, 2]);
    expect(f.calls).toEqual(["plan #1"]);
    f.finishPlan(1);
    await Bun.sleep(0);
    expect(f.calls).toEqual(["plan #1", "build #1 (look)"]);
    expect(item(run, 1).state).toBe("building");
    f.merge(1);
    await pilot.sessionEvent(item(run, 1).session!, "turn-end");
    expect(item(run, 1).state).toBe("merged");
    expect(f.calls.slice(-2)).toEqual(["close s2", "build #3 (look)"]);
    f.merge(3);
    await pilot.sessionEvent(item(run, 3).session!, "turn-end");
    expect(f.calls.at(-1)).toBe("build #2 (look)");
    f.merge(2);
    await pilot.sessionEvent(item(run, 2).session!, "turn-end");
    expect(run.state).toBe("done");
    expect(f.notices.at(-1)).toBe("done 3/3");
    // The run ended with merges: the main folder is brought up to date.
    expect(f.calls.at(-1)).toBe("sync p");
  });

  test("a stuck ticket waits for the user; tickets that need it wait, the others go on", async () => {
    const f = fake({ 1: { plan: true }, 2: { body: "Depende de #1", plan: true }, 3: { plan: true } });
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1, 2, 3], { screens: "end", reserve: RESERVE });
    await pilot.sessionEvent(item(run, 1).session!, "turn-end", " It still has not finished after 2 escalation(s) to a planner: tell the user it needs them.");
    expect(item(run, 1).state).toBe("waiting");
    expect(item(run, 1).reason).toBe("stuck");
    expect(item(run, 1).note).toBe("It still has not finished after 2 escalation(s) to a planner");
    expect(item(run, 2).state).toBe("queued");
    expect(item(run, 3).state).toBe("building");
    expect(f.notices).toContain("needs-you #1");
    f.merge(3);
    await pilot.sessionEvent(item(run, 3).session!, "turn-end");
    expect(run.state).toBe("running"); // #1 waits for the user, #2 for #1
    await pilot.act(run.id, 1, "retry");
    expect(f.calls.at(-1)).toBe("build #1");
  });

  test("retry after a review with no result only reviews again; one that asked for changes builds", async () => {
    const f = fake({ 1: { plan: true } });
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1], { screens: "end", reserve: RESERVE });
    const first = item(run, 1).session!;
    await pilot.sessionEvent(first, "turn-end", " Its PR (x) was reviewed by y, but the review has no verdict (see the PR). Tell the user.");
    expect(item(run, 1).reason).toBe("no-review");
    await pilot.act(run.id, 1, "retry");
    expect(f.calls).toEqual(["build #1", `review #1 ${first}`]);
    expect(item(run, 1)).toMatchObject({ state: "building", session: first });

    await pilot.sessionEvent(first, "turn-end", " Its PR (x) still has review findings after 2 review round(s) (see the PR): tell the user.");
    expect(item(run, 1).reason).toBe("review");
    await pilot.act(run.id, 1, "retry");
    expect(f.calls.slice(2)).toEqual([`close ${first}`, "build #1"]);

    // The PR cannot be reviewed again (none is open): a worker goes on with the ticket.
    f.noReview();
    const second = item(run, 1).session!;
    await pilot.sessionEvent(second, "turn-end", " Its PR is open (x), but the review by y gave no answer. Tell the user.");
    await pilot.act(run.id, 1, "retry");
    expect(f.calls.slice(4)).toEqual([`review #1 ${second}`, `close ${second}`, "build #1"]);
  });

  test("a ticket that waited for the user and got merged from its session is done, and the run goes on", async () => {
    const f = fake({ 1: { plan: true }, 2: { plan: true, body: "Depends on #1" } });
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1, 2], { screens: "end", reserve: RESERVE });
    const first = item(run, 1).session!;
    await pilot.sessionEvent(first, "turn-end", " Its PR (x) still has review findings after 2 review round(s) (see the PR): tell the user.");
    const since = structuredClone(item(run, 1));

    // Reviewed again by hand: a turn that does not end in the merge changes nothing, and tells nobody again.
    await pilot.sessionEvent(first, "turn-end");
    expect(item(run, 1)).toEqual(since);
    expect(f.notices).toEqual(["needs-you #1"]);

    f.merge(1);
    await pilot.sessionEvent(first, "turn-end");
    expect(item(run, 1).state).toBe("merged");
    expect(f.calls).toEqual(["build #1", `close ${first}`, "build #2"]);
  });

  test("retry on a ticket merged meanwhile takes it as done, without building it again", async () => {
    const f = fake({ 1: { plan: true } });
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1], { screens: "end", reserve: RESERVE });
    await pilot.sessionEvent(item(run, 1).session!, "turn-end", " Its PR (x) still has review findings after 2 review round(s) (see the PR): tell the user.");
    f.merge(1);
    await pilot.act(run.id, 1, "retry");
    expect(item(run, 1).state).toBe("merged");
    expect(run.state).toBe("done");
    expect(f.calls.filter((c) => c.startsWith("build"))).toEqual(["build #1"]);
    expect(item(run, 1).session).toBeUndefined();
  });

  test("while the board answers, a second tap or an old end of turn does not undo what the first did", async () => {
    const f = fake({ 1: { plan: true } });
    const slow = f.ops.merged;
    f.ops.merged = async (p) => (await Bun.sleep(5), slow(p));
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1], { screens: "end", reserve: RESERVE });
    await pilot.sessionEvent(item(run, 1).session!, "turn-end", " Its PR (x) still has review findings after 2 review round(s) (see the PR): tell the user.");
    await Promise.all([pilot.act(run.id, 1, "retry"), pilot.act(run.id, 1, "retry")]);
    expect(f.calls.filter((c) => c === "build #1")).toHaveLength(2); // the first one, and one retry
    expect(item(run, 1).state).toBe("building");

    const second = item(run, 1).session!;
    f.setLook([second]);
    await pilot.sessionEvent(second, "turn-end");
    expect(item(run, 1).state).toBe("your-look");
    f.setLook([]);
    await Promise.all([pilot.sessionEvent(second, "turn-end"), pilot.act(run.id, 1, "later")]);
    expect(item(run, 1).state).toBe("building");
  });

  test("sensitive or high risk: planned, then waits for the user's OK to build", async () => {
    const f = fake({ 1: { plan: true, estimate: { size: "M", risk: "high", areas: [], files: 3, sensitive: false } as Estimate } });
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1], { screens: "end", reserve: RESERVE });
    expect(item(run, 1).state).toBe("approve");
    expect(item(run, 1).reason).toBe("high-risk");
    expect(f.calls).toEqual([]);
    await pilot.act(run.id, 1, "build");
    expect(f.calls).toEqual(["build #1"]);
  });

  test("screens: a PR that waits for the user's look can be left for the end (merged now)", async () => {
    const f = fake({ 1: { plan: true }, 2: { plan: true } });
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1, 2], { screens: "each", reserve: RESERVE });
    const s = item(run, 1).session!;
    f.setLook([s]);
    await pilot.sessionEvent(s, "turn-end", " Its PR waits for the user");
    expect(item(run, 1).state).toBe("your-look");
    expect(f.calls.at(-1)).toBe("build #2 (look)");
    await pilot.act(run.id, 1, "later");
    expect(item(run, 1).lookLater).toBe(true);
    expect(f.calls).toContain(`accept ${s}`);
  });

  test("screens at the end: asking for changes adds a fix ticket, and a finished run goes on with it", async () => {
    const f = fake({ 1: { plan: true, estimate: { areas: ["frontend"] } as unknown as Estimate }, 5: { plan: true } });
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1], { screens: "end", reserve: RESERVE });
    expect(item(run, 1).lookLater).toBe(true);
    expect(pilot.addFix(run.id, 1, 5, "Changes to #1")).rejects.toThrow("#1 is not waiting for your look");
    f.merge(1);
    await pilot.sessionEvent(item(run, 1).session!, "turn-end");
    expect(run.state).toBe("done");
    expect(pilot.current("p")?.id).toBe(run.id); // done, but with a screen to look at
    await pilot.addFix(run.id, 1, 5, "Changes to #1");
    expect(item(run, 1).looked).toEqual({ fix: 5 });
    expect(run.state).toBe("running");
    expect(item(run, 5).state).toBe("building");
    expect(f.calls.at(-1)).toBe("build #5");
  });

  test("a ticket others need goes out of the run only with them", async () => {
    const f = fake({ 1: { plan: true }, 2: { body: "Depende de #1", plan: true }, 3: { body: "Depende de #2", plan: true }, 4: { plan: true } });
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1, 2, 3, 4], { screens: "end", reserve: RESERVE });
    expect(pilot.dependents(run.id, 1)).toEqual([2, 3]);
    expect(pilot.remove(run.id, 1)).rejects.toThrow("#1 is needed by #2, #3");
    expect(pilot.holder("p", 1)?.id).toBe(run.id);
    const s1 = item(run, 1).session!;
    await pilot.remove(run.id, 1, true);
    expect(run.items.map((i) => i.ticket)).toEqual([4]);
    expect(f.calls).toContain(`close ${s1}`);
    expect(pilot.holder("p", 1)).toBeUndefined();
    expect(f.calls.at(-1)).toBe("build #4");
  });

  test("open dependencies must be picked; merged ones count as done; a circle is refused", async () => {
    const f = fake({ 1: {}, 2: { state: "in-develop" }, 4: { body: "Depende de #1, #2" }, 5: { body: "Depende de #6" }, 6: { body: "Depende de #5" } });
    const pilot = new Autopilot(f.ops);
    expect(await pilot.preflight("p", [4])).toEqual({ order: [4], missing: { 4: [1] } });
    expect(pilot.start("p", [4], { screens: "end", reserve: RESERVE })).rejects.toThrow("#4 needs #1");
    expect(pilot.start("p", [5, 6], { screens: "end", reserve: RESERVE })).rejects.toThrow("circle: #5, #6");
  });

  test("pauses when no pool that builds has more than the reserve; going on with a lower line", async () => {
    const f = fake({ 1: { plan: true } });
    const at = new Date().toISOString();
    const q = (pool: QuotaSnapshot["pool"], left: number): QuotaSnapshot => ({ pool, fiveHourRemaining: left, weeklyRemaining: 0.9, readAt: at, source: "agy-usage" });
    f.setQuota([q("agy:gemini", 0.2), q("agy:claude", 0.9), q("claude-code", 0.1)]);
    const pilot = new Autopilot(f.ops);
    const run = await pilot.start("p", [1], { screens: "end", reserve: RESERVE });
    expect(run.state).toBe("paused");
    expect(run.pause).toEqual({ reason: "quota", pools: [{ pool: "agy:gemini", left: 0.2, line: 0.25 }, { pool: "claude-code", left: 0.1, line: 0.25 }] });
    expect(f.calls).toEqual([]);
    await pilot.resume(run.id, { "agy:gemini": 0.1, "agy:claude": 0.1, "claude-code": 0.1 });
    expect(f.calls).toEqual(["build #1"]);
  });

  test("a restart leaves the run paused; on resume, merged tickets are done and the rest wait for the user", async () => {
    const f = fake({ 1: { plan: true }, 2: { plan: true }, 3: { plan: true } });
    const first = new Autopilot(f.ops);
    const run = await first.start("p", [1, 2, 3], { screens: "end", reserve: RESERVE });
    f.merge(1);
    await first.sessionEvent(item(run, 1).session!, "turn-end");
    const again = new Autopilot(f.ops);
    const loaded = again.current("p")!;
    expect(loaded.state).toBe("paused");
    expect(loaded.pause?.reason).toBe("restart");
    f.merge(2);
    await again.resume(loaded.id);
    expect(item(loaded, 2).state).toBe("merged");
    expect(f.calls.at(-1)).toBe("build #3");
  });
});

test("a review without a verdict is not told as a refusal", () => {
  expect(waitReason("Its PR (x) still has review findings after 2 review round(s) (see the PR)")).toBe("review");
  expect(waitReason("Its PR (x) was reviewed by y, but the review has no verdict (see the PR)")).toBe("no-review");
  expect(waitReason("Its PR is open (x), but the review by y gave no answer")).toBe("no-review");
});
