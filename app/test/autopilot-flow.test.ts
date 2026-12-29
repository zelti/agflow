// The autopilot through the daemon's HTTP API, with fake agents and a fake board: picked tickets are built one
// after another, and a ticket in the run cannot be started by hand.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/daemon/server.ts";
import { SessionManager } from "../src/daemon/manager.ts";
import { Store } from "../src/daemon/store.ts";
import type { Board, ProjectRegistry, Ticket } from "../src/shared/contracts.ts";
import type { Project, QuotaSnapshot } from "../src/shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "agflow-autopilot-"));
const projectPath = join(dir, "proj");
const project: Project = { name: "proj", path: projectPath } as Project;
let manager: SessionManager;

beforeAll(() => {
  process.env.AGFLOW_AGY_ACP = join(import.meta.dir, "fake-agent.ts");
  process.env.FAKE_AGENT_LOG = join(dir, "agent.log");
  process.env.FAKE_AGENT_ANY_MODEL = "1";
  process.env.AGFLOW_HOME = join(dir, "home");
  mkdirSync(join(projectPath, ".agflow"), { recursive: true });
  writeFileSync(join(projectPath, ".agflow", "VERSION"), "2.8.1\n");
  mkdirSync(join(dir, "home", "config"), { recursive: true });
  writeFileSync(join(dir, "home", "config", "config.json"), JSON.stringify({ excluded: ["claude-code"], review: { auto: false, user: "never" } }));
});
afterAll(async () => {
  await manager?.closeAll();
  for (const key of ["AGFLOW_AGY_ACP", "FAKE_AGENT_LOG", "FAKE_AGENT_ANY_MODEL", "AGFLOW_HOME"]) delete process.env[key];
  rmSync(dir, { recursive: true, force: true });
});

const until = async (what: () => boolean | Promise<boolean>, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (await what()) return;
  throw new Error("timed out");
};

test("picked tickets are built in order, and a ticket in the run is not for a hand-started run", async () => {
  const merged: number[] = [];
  const taken: number[] = [];
  const bodies: Record<number, string> = { 1: "Qué: base", 2: "Qué: más\n\nDepende de #1" };
  const board: Board = {
    available: async () => [],
    show: async (_p, n): Promise<Ticket> => ({ number: n, title: `Ticket ${n}`, state: "todo", body: bodies[n] }) as Ticket,
    take: async (_p, n) => {
      taken.push(n);
      const wt = join(projectPath, ".worktrees", `t${n}`);
      mkdirSync(wt, { recursive: true });
      // The fake worker "finishes" its ticket: the board shows it merged when its turn ends.
      merged.push(n);
      return wt;
    },
    release: async () => {},
    comment: async () => {},
    summary: async () => ({ blocked: [], ready: [...merged] }),
  };
  const projects: ProjectRegistry = {
    list: async () => [project],
    get: async (name) => (name === project.name ? project : undefined),
    add: async () => project,
    remove: async () => {},
  };
  const full = (pool: QuotaSnapshot["pool"]) =>
    ({ pool, fiveHourRemaining: 0.9, weeklyRemaining: 0.9, source: "agy-usage", readAt: new Date().toISOString() }) as QuotaSnapshot;
  manager = new SessionManager(new Store(":memory:"));
  // Both tickets are planned already, so the run goes straight to building.
  manager.store.savePlan("proj", 1, "plan 1");
  manager.store.savePlan("proj", 2, "plan 2");
  const app = createApp({ manager, projects, board, quota: () => [full("agy:gemini"), full("agy:claude"), full("claude-code")] });
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  const check = await (await post("/projects/proj/autopilot/check", { tickets: [2] })).json();
  expect(check).toEqual({ order: [2], missing: { 2: [1] } });

  const res = await post("/projects/proj/autopilot", { tickets: [2, 1], screens: "end", reserve: { "agy:gemini": 0.15, "agy:claude": 0.15, "claude-code": 0.15 } });
  expect(res.status).toBe(200);
  const started = await res.json();

  // #2 is the run's: starting it by hand is refused.
  const byHand = await post("/sessions", { project: "proj", role: "worker", ticket: 2, agent: "agy", model: "gemini-4-hydrogen-medium" });
  expect(byHand.status).toBe(400);
  expect((await byHand.json()).error).toContain(`#2 is in the autopilot (run ${started.id})`);

  // Done, with nothing left to look at: the project has no current run any more.
  await until(async () => taken.length === 2 && (await (await app.request("/projects/proj/autopilot")).json()) === null);
  expect(taken).toEqual([1, 2]);
  // The last worker's session closes in the background, a moment after the run ends.
  const states = () => manager.list().filter((x) => x.role === "worker").map((x) => x.state);
  await until(() => states().every((x) => x === "closed"));
  expect(states()).toEqual(["closed", "closed"]);
}, 30000);

test("a worker that a planner helps is still on its ticket: the run waits for it, and says why once it is stuck", async () => {
  /** How many planners #1 had when #2 was taken. */
  let plannersBefore: number | undefined;
  const own = new SessionManager(new Store(":memory:"));
  own.store.savePlan("proj", 1, "plan 1");
  own.store.savePlan("proj", 2, "plan 2");
  const board: Board = {
    available: async () => [],
    show: async (_p, n): Promise<Ticket> => ({ number: n, title: `Ticket ${n}`, state: "todo", body: "" }) as Ticket,
    take: async (_p, n) => {
      if (n === 2) plannersBefore = own.list().filter((x) => x.role === "planner" && x.ticket === 1).length;
      const wt = join(projectPath, ".worktrees", `s${n}`);
      mkdirSync(wt, { recursive: true });
      return wt;
    },
    release: async () => {},
    comment: async () => {},
    summary: async () => ({ blocked: [], ready: [] }),
  };
  const projects = { list: async () => [project], get: async () => project } as unknown as ProjectRegistry;
  const full = (pool: QuotaSnapshot["pool"]) =>
    ({ pool, fiveHourRemaining: 0.9, weeklyRemaining: 0.9, source: "agy-usage", readAt: new Date().toISOString() }) as QuotaSnapshot;
  const app = createApp({ manager: own, projects, board, quota: () => [full("agy:gemini"), full("agy:claude"), full("claude-code")] });
  try {
    const res = await app.request("/projects/proj/autopilot", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tickets: [1, 2], screens: "end", reserve: { "agy:gemini": 0.15, "agy:claude": 0.15, "claude-code": 0.15 } }),
    });
    expect(res.status).toBe(200);
    await until(() => plannersBefore !== undefined);
    expect(plannersBefore).toBe(2);
    const run = (await (await app.request("/projects/proj/autopilot")).json()) as { items: { ticket: number; state: string; reason?: string }[] };
    expect(run.items.find((i) => i.ticket === 1)).toMatchObject({ state: "waiting", reason: "stuck" });
  } finally {
    await own.closeAll();
  }
}, 30000);

test("asking for changes on a merged ticket's page creates a ticket; one not merged is refused", async () => {
  const crew = join(projectPath, ".agflow", "crew");
  const log = join(dir, "crew.log");
  writeFileSync(crew, `#!/bin/sh\necho "$@" >> ${log}\necho 7\n`);
  chmodSync(crew, 0o755);
  const states: Record<number, string> = { 4: "in-develop", 5: "open", 6: "todo" };
  const board = {
    show: async (_p: Project, n: number) => ({ number: n, title: `Ticket ${n}`, state: states[n]!, body: "Asks for X" }),
    // GitHub: merged issues stay open, the board's summary knows.
    summary: async () => ({ blocked: [], ready: [5] }),
  } as unknown as Board;
  const projects = { get: async () => project } as unknown as ProjectRegistry;
  const own = new SessionManager(new Store(":memory:"));
  const app = createApp({ manager: own, projects, board, quota: () => [] });
  const fix = (n: number, text: string) =>
    app.request(`/projects/proj/tickets/${n}/fix`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });

  expect(await (await app.request("/projects/proj/tickets/5")).json()).toMatchObject({ request: "Asks for X", merged: true });
  expect(await (await app.request("/projects/proj/tickets/6")).json()).toMatchObject({ merged: false });
  expect(await (await fix(4, "Read .env")).json()).toEqual({ ticket: 7, building: false });
  expect(await (await fix(5, "Bigger")).json()).toEqual({ ticket: 7, building: false });
  expect((await fix(6, "x")).status).toBe(400);
  expect((await fix(4, "  ")).status).toBe(400);
  const calls = await Bun.file(log).text();
  expect(calls.match(/ticket new --number/g)).toHaveLength(2);
  expect(calls).toContain("#4: Read .env");
});
