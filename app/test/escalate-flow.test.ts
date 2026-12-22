// The whole escalation loop through the daemon's HTTP API, with fake agents and a fake board:
// a worker that ends its turn without finishing gets a planner's revised plan, at most `escalations` times.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/daemon/server.ts";
import { SessionManager } from "../src/daemon/manager.ts";
import { Store } from "../src/daemon/store.ts";
import type { Board, ProjectRegistry, Ticket } from "../src/shared/contracts.ts";
import type { Project, QuotaSnapshot } from "../src/shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "agflow-escalate-"));
const log = join(dir, "agent.log");
const projectPath = join(dir, "proj");
const project: Project = { name: "proj", path: projectPath } as Project;
let manager: SessionManager;

beforeAll(() => {
  process.env.AGFLOW_AGY_ACP = join(import.meta.dir, "fake-agent.ts");
  process.env.FAKE_AGENT_LOG = log;
  process.env.FAKE_AGENT_ANY_MODEL = "1";
  process.env.AGFLOW_HOME = join(dir, "home");
  mkdirSync(join(projectPath, ".agflow"), { recursive: true });
  writeFileSync(join(projectPath, ".agflow", "VERSION"), "2.8.1\n");
  // Never start the real Claude Code in a test: its pool is excluded.
  mkdirSync(join(dir, "home", "config"), { recursive: true });
  writeFileSync(join(dir, "home", "config", "config.json"), JSON.stringify({ excluded: ["claude-code"] }));
});
afterAll(async () => {
  await manager?.closeAll();
  for (const key of ["AGFLOW_AGY_ACP", "FAKE_AGENT_LOG", "FAKE_AGENT_ANY_MODEL", "AGFLOW_HOME"]) delete process.env[key];
  rmSync(dir, { recursive: true, force: true });
});

const until = async (what: () => boolean, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (what()) return;
  throw new Error("timed out");
};
const prompts = () => (readFileSync(log, { encoding: "utf8", flag: "a+" }).match(/^session\/prompt .*$/gm) ?? []);

test("a stuck worker gets a planner from the other company, twice, then the user is told", async () => {
  const comments: string[] = [];
  const board: Board = {
    available: async () => [],
    show: async (_p, n): Promise<Ticket> => ({ number: n, title: "Add a thing", state: "open" }) as Ticket,
    take: async () => {
      const wt = join(projectPath, ".worktrees", "t7");
      mkdirSync(wt, { recursive: true });
      return wt;
    },
    release: async () => {},
    comment: async (_p, _n, text) => void comments.push(text),
    summary: async () => ({ blocked: [], ready: [] }),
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
  const app = createApp({ manager, projects, board, quota: () => [full("agy:gemini"), full("agy:claude"), full("claude-code")] });

  const res = await app.request("/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "proj", role: "worker", ticket: 7, agent: "agy", model: "gemini-4-hydrogen-medium" }),
  });
  expect(res.status).toBe(200);

  // 1 worker turn, then 2 rounds of (planner, worker), then it stops.
  await until(() => prompts().length >= 5 && comments.length >= 2);
  await Bun.sleep(500);
  const all = prompts();
  expect(all.length).toBe(5);
  // The worker's resume carries the planner's plan (here the fake's echo of the planner's prompt).
  const resumes = all.filter((p) => p.includes("a planner reviewed your work"));
  expect(resumes).toHaveLength(2);
  expect(all.filter((p) => p.includes("needs a revised plan") && !resumes.includes(p))).toHaveLength(2);
  // The planners came from the other company: Antigravity's Claude, not Gemini.
  const models = readFileSync(log, "utf8").match(/session\/set_model .*"modelId":"([^"]+)"/g) ?? [];
  expect(models.filter((m) => m.includes("claude-")).length).toBe(2);
  expect(comments).toHaveLength(2);
}, 30000);
