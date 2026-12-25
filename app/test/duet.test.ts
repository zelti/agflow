// A question for two models, through the daemon's HTTP API with fake agents: both answer without seeing each other,
// the first writes the final answer, and another round has the second review it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/daemon/server.ts";
import { SessionManager } from "../src/daemon/manager.ts";
import { Store } from "../src/daemon/store.ts";
import type { Board, ProjectRegistry } from "../src/shared/contracts.ts";
import type { Project, QuotaSnapshot, SessionInfo } from "../src/shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "agflow-duet-"));
const log = join(dir, "agent.log");
const project = { name: "proj", path: join(dir, "proj") } as Project;
const KEYS = ["AGFLOW_AGY_ACP", "FAKE_AGENT_LOG", "FAKE_AGENT_ANY_MODEL", "AGFLOW_HOME"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
let manager: SessionManager;
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  Object.assign(process.env, { AGFLOW_AGY_ACP: join(import.meta.dir, "fake-agent.ts"), FAKE_AGENT_LOG: log, FAKE_AGENT_ANY_MODEL: "1", AGFLOW_HOME: join(dir, "home") });
  mkdirSync(join(project.path, ".agflow"), { recursive: true });
  writeFileSync(join(project.path, ".agflow", "VERSION"), "2.8.1\n");
  mkdirSync(join(dir, "home", "config"), { recursive: true });
  writeFileSync(join(dir, "home", "config", "config.json"), JSON.stringify({ excluded: ["claude-code"] }));
  manager = new SessionManager(new Store(":memory:"));
  const projects = { list: async () => [project], get: async () => project } as unknown as ProjectRegistry;
  const full = (pool: QuotaSnapshot["pool"]) => ({ pool, fiveHourRemaining: 0.9, weeklyRemaining: 0.9, source: "agy-usage", readAt: new Date().toISOString() }) as QuotaSnapshot;
  app = createApp({ manager, projects, board: {} as Board, quota: () => [full("agy:gemini"), full("agy:claude")] });
});
afterAll(async () => {
  await manager.closeAll();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

const post = (path: string, body: unknown = {}) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ask = async (prompt: string, more: object = {}) => {
  const res = await post("/sessions", { project: "proj", role: "chat", agent: "agy", model: "gemini-4-hydrogen-medium", prompt, second: {}, ...more });
  const info = (await res.json()) as SessionInfo & { error?: string };
  if (res.status !== 200) throw new Error(info.error);
  return info.id;
};
const duet = (id: string) => manager.history(id).flatMap((e) => (e.event.type === "duet" ? [e.event] : []));
const steps = (id: string) => duet(id).map((e) => e.what).join(" ");
const helpers = (id: string) => manager.list().filter((s) => s.helps === id);
const until = async (what: () => boolean) => {
  for (const end = Date.now() + 10000; Date.now() < end; await Bun.sleep(20)) if (what()) return;
  throw new Error("timed out");
};
const done = (id: string, text: string) => until(() => steps(id) === text && manager.require(id).info.state === "idle" && !manager.require(id).busy);

test("both answer the same question, and the first writes the final answer from both", async () => {
  const id = await ask("duet one");
  await done(id, "start other final");
  const [start, other] = duet(id);
  expect(start).toMatchObject({ a: expect.stringContaining("Hydrogen"), round: 1, second: { agent: "agy", pool: "agy:claude" } });
  expect(other).toMatchObject({ text: "echo: duet one" });
  const prompts = readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("session/prompt"));
  expect(prompts).toHaveLength(3);
  expect(prompts[2]).toContain("answered the user's same question");
  await until(() => helpers(id).every((s) => s.state === "closed"));
  expect(helpers(id)).toHaveLength(1);
  // The draft is not part of the answer any more.
  expect(manager.require(id).lastReply()).not.toContain("echo: duet one\n\necho");

  // Another round: the second model asks for changes, so the first writes it again.
  expect((await post(`/sessions/${id}/again`)).status).toBe(200);
  await done(id, "start other final start other final");
  expect(duet(id)[3]).toMatchObject({ round: 2 });
  expect(manager.require(id).lastReply()).toContain("Check the port.");
}, 20000);

test("another round with nothing to fix leaves the answer as it is", async () => {
  const id = await ask("duet fine already");
  await done(id, "start other final");
  await post(`/sessions/${id}/again`);
  await done(id, "start other final start other agreed");
}, 20000);

test("a message while they are on it stops them and is answered", async () => {
  const id = await ask("duet slow-second");
  await until(() => manager.require(id).info.state === "idle" && helpers(id).length === 1);
  expect((await post(`/sessions/${id}/prompt`, { text: "wait, this" })).status).toBe(200);
  await until(() => manager.require(id).lastReply() === "echo: wait, this");
  expect(steps(id)).toBe("start stopped");
  await until(() => helpers(id).every((s) => s.state === "closed"));
}, 20000);

test("when the second model cannot answer, the first one's answer stands", async () => {
  const id = await ask("duet no-second");
  await done(id, "start alone");
  expect(duet(id)[1]).toMatchObject({ who: "a" });
  expect(manager.require(id).lastReply()).toBe("echo: duet no-second");
}, 20000);

test("cut short by a restart, it says so when reopened", async () => {
  const id = await ask("duet slow-second");
  await until(() => manager.require(id).info.state === "idle" && helpers(id).length === 1);
  await manager.require(id).close();
  await until(() => helpers(id).every((s) => s.state === "closed"));
  expect((await post(`/sessions/${id}/resume`)).status).toBe(200);
  expect(steps(id)).toBe("start stopped");
}, 20000);

test("two different models, and only for questions", async () => {
  await expect(ask("x", { second: { agent: "agy", model: "gemini-4-hydrogen-medium" } })).rejects.toThrow("two different models");
  await expect(ask("x", { role: "free" })).rejects.toThrow("read-only conversation");
});
