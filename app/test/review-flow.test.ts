// Cross-vendor review through the daemon's HTTP API, with fake agents, a fake board and a fake gh:
// the worker's PR is reviewed by the other company, the worker fixes what is asked, and a second review approves.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/daemon/server.ts";
import { SessionManager } from "../src/daemon/manager.ts";
import { Store } from "../src/daemon/store.ts";
import { parseVerdict, userReviewsByDefault } from "../src/daemon/review.ts";
import type { Board, ProjectRegistry, Ticket } from "../src/shared/contracts.ts";
import type { Project, QuotaSnapshot } from "../src/shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "agflow-review-"));
const log = join(dir, "agent.log");
const ghLog = join(dir, "gh.log");
const projectPath = join(dir, "proj");
const project: Project = { name: "proj", path: projectPath } as Project;
const PR = "https://github.com/o/r/pull/12";
let manager: SessionManager;
let app: ReturnType<typeof createApp>;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const key of ["AGFLOW_AGY_ACP", "FAKE_AGENT_LOG", "FAKE_AGENT_ANY_MODEL", "FAKE_VERDICTS", "AGFLOW_HOME", "PATH"]) saved[key] = process.env[key];
  process.env.AGFLOW_AGY_ACP = join(import.meta.dir, "fake-agent.ts");
  process.env.FAKE_AGENT_LOG = log;
  process.env.FAKE_AGENT_ANY_MODEL = "1";
  process.env.FAKE_VERDICTS = "changes,approve";
  process.env.AGFLOW_HOME = join(dir, "home");
  mkdirSync(join(projectPath, ".agflow"), { recursive: true });
  writeFileSync(join(projectPath, ".agflow", "VERSION"), "2.8.1\n");
  writeFileSync(join(projectPath, ".agflow.json"), JSON.stringify({ repo: "o/r" }));
  mkdirSync(join(dir, "home", "config"), { recursive: true });
  writeFileSync(join(dir, "home", "config", "config.json"), JSON.stringify({ excluded: ["claude-code"] }));
  // A fake gh: an open PR for any branch, base develop; comments are logged.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\necho "$@" >> ${ghLog}\ncase "$1 $2" in\n  "pr list") echo ${PR} ;;\n  "pr view") echo develop ;;\nesac\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;
});
afterAll(async () => {
  await manager?.closeAll();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

const until = async (what: () => boolean, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (what()) return;
  throw new Error("timed out");
};
const read = (file: string) => readFileSync(file, { encoding: "utf8", flag: "a+" });
const prompts = () => read(log).match(/^session\/prompt .*$/gm) ?? [];
const comments = () => read(ghLog).split("\n").filter((l) => l.startsWith("pr comment"));

test("the verdict line: the last one wins, any case", () => {
  expect(parseVerdict("ok\nVERDICT: approve")).toBe("approve");
  expect(parseVerdict("VERDICT: changes\n...\n**VERDICT: Approve**")).toBe("approve");
  expect(parseVerdict("End with `VERDICT: approve` or ...")).toBeUndefined();
});

test("the user looks at tickets that touch screens by default", () => {
  expect(userReviewsByDefault(undefined, ["backend", "db", "frontend"])).toBe(true);
  expect(userReviewsByDefault("ui", ["backend", "db"])).toBe(false);
  expect(userReviewsByDefault("ui", undefined)).toBe(false);
  expect(userReviewsByDefault("always", [])).toBe(true);
  expect(userReviewsByDefault("never", ["ui"])).toBe(false);
});

test("a worker's PR is reviewed by the other company, fixed, and approved", async () => {
  const board: Board = {
    available: async () => [],
    show: async (_p, n): Promise<Ticket> => ({ number: n, title: "Add a thing", state: "open" }) as Ticket,
    take: async (_p, n) => {
      const wt = join(projectPath, ".worktrees", `t${n}`);
      mkdirSync(wt, { recursive: true });
      spawnSync("git", ["init", "-q", "-b", `feat/${n}-add-a-thing`, wt]);
      return wt;
    },
    release: async () => {},
    comment: async () => {},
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
  app = createApp({ manager, projects, board, quota: () => [full("agy:gemini"), full("agy:claude"), full("claude-code")] });

  const res = await app.request("/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "proj", role: "worker", ticket: 7, agent: "agy", model: "gemini-4-hydrogen-medium" }),
  });
  expect(res.status).toBe(200);

  // worker, review (changes), worker's fix, review (approve), worker merges.
  await until(() => prompts().length >= 5 && comments().length >= 2);
  await Bun.sleep(500);
  const all = prompts();
  expect(all).toHaveLength(5);
  // The worker is told not to merge before the review, and to merge after the approval.
  expect(all[0]).toContain("Do not merge it");
  expect(all[4]).toContain("approved it. Now merge it");
  expect(all.filter((p) => p.includes("Review the pull request"))).toHaveLength(2);
  expect(all.filter((p) => p.includes("asks for changes"))).toHaveLength(1);
  expect(comments()).toHaveLength(2);
  // The reviewers came from the other company.
  const models = read(log).match(/session\/set_model .*"modelId":"([^"]+)"/g) ?? [];
  expect(models.filter((m) => m.includes("claude-"))).toHaveLength(2);
  // A reviewer cannot be started on its own.
  const direct = await app.request("/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project: "proj", role: "reviewer", ticket: 7 }),
  });
  expect(direct.status).toBe(400);
}, 30000);

test("a PR the user looks at waits after the model approves, and merges only when the user approves", async () => {
  // The third review prompt approves (the first test used two).
  const post = (path: string, body: unknown) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const res = await post("/sessions", { project: "proj", role: "worker", ticket: 8, agent: "agy", model: "gemini-4-hydrogen-medium", userReview: true });
  expect(res.status).toBe(200);
  const id = ((await res.json()) as { id: string }).id;
  const events = () => manager.store.events(id).map((e) => e.event);
  await until(() => events().some((e) => e.type === "your-review"));
  await until(() => manager.get(id)?.info.state === "idle");
  const mine = () => prompts().slice(5);
  // worker, review (approve): no merge yet.
  expect(mine()).toHaveLength(2);
  expect(mine()[0]).toContain("Do not merge it");
  const waiting = events().find((e) => e.type === "your-review");
  expect(waiting).toMatchObject({ type: "your-review", pr: PR, review: "approved" });

  // Asking for changes: the worker makes them, and it waits for the user again (no new model review).
  expect((await post(`/sessions/${id}/changes`, { text: "Venezuela first" })).status).toBe(200);
  await until(() => events().filter((e) => e.type === "your-review").length === 2);
  await until(() => manager.get(id)?.info.state === "idle");
  expect(mine()).toHaveLength(3);
  expect(mine()[2]).toContain("Venezuela first");

  expect((await post(`/sessions/${id}/accept`, {})).status).toBe(200);
  await until(() => mine().length === 4);
  expect(mine()[3]).toContain("The user reviewed your PR");
  // Nothing waits any more: a second approval is refused.
  await until(() => manager.get(id)?.info.state === "idle");
  expect((await post(`/sessions/${id}/accept`, {})).status).not.toBe(200);
}, 40000);
