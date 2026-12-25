// A run's ticket whose review gave no verdict: Retry reviews the same PR again, also after its worker's session
// closed (a restart), and the approval merges it. No second worker starts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/daemon/server.ts";
import { SessionManager } from "../src/daemon/manager.ts";
import { Store } from "../src/daemon/store.ts";
import type { AutopilotRun } from "../src/shared/autopilot.ts";
import type { Board, ProjectRegistry, Ticket } from "../src/shared/contracts.ts";
import type { Project, QuotaSnapshot } from "../src/shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "agflow-again-"));
const log = join(dir, "agent.log");
const projectPath = join(dir, "proj");
const project = { name: "proj", path: projectPath } as Project;
const saved: Record<string, string | undefined> = {};
let manager: SessionManager;

beforeAll(() => {
  for (const key of ["AGFLOW_AGY_ACP", "FAKE_AGENT_LOG", "FAKE_AGENT_ANY_MODEL", "FAKE_VERDICTS", "AGFLOW_HOME", "PATH"]) saved[key] = process.env[key];
  mkdirSync(join(projectPath, ".agflow"), { recursive: true });
  mkdirSync(join(dir, "home", "config"), { recursive: true });
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(projectPath, ".agflow", "VERSION"), "2.8.1\n");
  writeFileSync(join(projectPath, ".agflow.json"), JSON.stringify({ repo: "o/r" }));
  writeFileSync(join(dir, "home", "config", "config.json"), JSON.stringify({ excluded: ["claude-code"], review: { user: "never" } }));
  writeFileSync(join(dir, "bin", "gh"), `#!/bin/sh\ncase "$1 $2" in\n  "pr list") echo https://github.com/o/r/pull/3 ;;\n  "pr view") echo develop ;;\nesac\n`);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  Object.assign(process.env, {
    AGFLOW_AGY_ACP: join(import.meta.dir, "fake-agent.ts"), FAKE_AGENT_LOG: log, FAKE_AGENT_ANY_MODEL: "1",
    FAKE_VERDICTS: "none,approve", AGFLOW_HOME: join(dir, "home"), PATH: `${join(dir, "bin")}:${process.env.PATH}`,
  });
});
afterAll(async () => {
  await manager?.closeAll();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

test("retry repeats only the review, on the reopened worker", async () => {
  const prompts = () => readFileSync(log, { encoding: "utf8", flag: "a+" }).match(/^session\/prompt .*$/gm) ?? [];
  const board = {
    available: async () => [],
    show: async (_p: Project, n: number) => ({ number: n, title: "A thing", state: "todo" }) as Ticket,
    take: async (_p: Project, n: number) => {
      const wt = join(projectPath, ".worktrees", `t${n}`);
      mkdirSync(wt, { recursive: true });
      spawnSync("git", ["init", "-q", "-b", `feat/${n}-a-thing`, wt]);
      return wt;
    },
    release: async () => {},
    comment: async () => {},
    summary: async () => ({ blocked: [], ready: prompts().some((p) => p.includes("Now merge it")) ? [4] : [] }),
  } as unknown as Board;
  const projects = { list: async () => [project], get: async () => project } as unknown as ProjectRegistry;
  const full = (pool: QuotaSnapshot["pool"]) =>
    ({ pool, fiveHourRemaining: 0.9, weeklyRemaining: 0.9, source: "agy-usage", readAt: new Date().toISOString() }) as QuotaSnapshot;
  manager = new SessionManager(new Store(":memory:"));
  manager.store.savePlan("proj", 4, "the plan");
  const app = createApp({ manager, projects, board, quota: () => [full("agy:gemini"), full("agy:claude"), full("claude-code")] });
  const post = async (path: string, body: unknown) =>
    (await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<AutopilotRun>;
  const run = async () => (await (await app.request("/projects/proj/autopilot")).json()) as AutopilotRun | null;
  const until = async (what: () => Promise<boolean>) => {
    for (const end = Date.now() + 15000; Date.now() < end; await Bun.sleep(50)) if (await what()) return;
    throw new Error("timed out");
  };

  const { id } = await post("/projects/proj/autopilot", { tickets: [4], screens: "end", reserve: { "agy:gemini": 0.1, "agy:claude": 0.1, "claude-code": 0.1 } });
  await until(async () => (await run())?.items[0]?.state === "waiting");
  const worker = (await run())!.items[0]!;
  expect(worker.reason).toBe("no-review");
  await manager.require(worker.session!).close(); // as a restart does

  await post(`/autopilot/${id}/items/4/retry`, {});
  await until(async () => (await run()) === null); // merged, and the run is done
  const all = prompts();
  expect(all).toHaveLength(4); // worker, review, review again, merge
  expect(all.filter((p) => p.includes("Work on ticket"))).toHaveLength(1);
  expect(all.filter((p) => p.includes("Review the pull request"))).toHaveLength(2);
  expect(manager.list().filter((s) => s.role === "worker").map((s) => s.id)).toEqual([worker.session!]);
}, 30000);
