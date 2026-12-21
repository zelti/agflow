import { afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "../src/daemon/manager.ts";
import { Store } from "../src/daemon/store.ts";
import type { ModelChoice, StoredEvent } from "../src/shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "agflow-session-"));
const log = join(dir, "agent.log");
const choice: ModelChoice = { agent: "agy", pool: "agy:gemini", model: "gemini-4-hydrogen-medium" };
let manager: SessionManager | undefined;

beforeAll(() => {
  process.env.AGFLOW_AGY_ACP = join(import.meta.dir, "fake-agent.ts");
  process.env.FAKE_AGENT_LOG = log;
});
afterEach(async () => {
  await manager?.closeAll();
  rmSync(log, { force: true });
});

function setup() {
  const store = new Store(":memory:");
  manager = new SessionManager(store);
  const events: StoredEvent[] = [];
  manager.subscribe((e) => events.push(e));
  return { store, manager, events };
}

test("starts, sets mode and model, and streams a turn", async () => {
  const { manager, events } = setup();
  const info = await manager.start({ project: "p", role: "worker", cwd: dir, choice });
  expect(info.state).toBe("idle");
  const calls = readFileSync(log, "utf8");
  expect(calls).toContain('session/set_mode {"sessionId":"fake-1","modeId":"auto"}');
  expect(calls).toContain('session/set_model {"sessionId":"fake-1","modelId":"gemini-4-hydrogen-medium"}');
  await manager.require(info.id).prompt("hello");
  expect(events.map((e) => e.event.type)).toContain("turn-end");
  expect(manager.require(info.id).lastReply()).toBe("echo: hello");
});

test("one live session per folder", async () => {
  const { manager } = setup();
  await manager.start({ project: "p", role: "chat", cwd: dir, choice });
  expect(manager.start({ project: "p", role: "chat", cwd: dir, choice })).rejects.toThrow(/already working/);
});

test("read-only sessions refuse edits without asking the user, and set AGFLOW mode default", async () => {
  const { manager } = setup();
  const info = await manager.start({ project: "p", role: "chat", cwd: dir, choice });
  expect(readFileSync(log, "utf8")).toContain('"modeId":"default"');
  await manager.require(info.id).prompt("permission");
  expect(manager.pendingPermissions()).toHaveLength(0);
  expect(manager.require(info.id).lastReply()).toBe("answer: no");
});

test("worker permissions wait for the user", async () => {
  const { manager, events } = setup();
  const info = await manager.start({ project: "p", role: "worker", cwd: dir, choice });
  const turn = manager.require(info.id).prompt("permission");
  while (manager.pendingPermissions().length === 0) await Bun.sleep(10);
  const [request] = manager.pendingPermissions();
  expect(request?.title).toBe("Write b.txt");
  expect(manager.require(info.id).info.state).toBe("waiting-permission");
  manager.resolvePermission(request!.id, "yes");
  await turn;
  expect(manager.require(info.id).lastReply()).toBe("answer: yes");
  expect(events.some((e) => e.event.type === "permission-resolved")).toBe(true);
});

test("cancel ends a slow turn and close stops the agent", async () => {
  const { manager, store } = setup();
  const info = await manager.start({ project: "p", role: "worker", cwd: dir, choice });
  const session = manager.require(info.id);
  const turn = session.prompt("slow");
  await Bun.sleep(50);
  session.cancel();
  await turn;
  expect(store.events(info.id).some((e) => e.event.type === "turn-end" && e.event.stopReason === "cancelled")).toBe(true);
  await session.close();
  expect(store.getSession(info.id)?.state).toBe("closed");
  expect(manager.get(info.id)).toBeUndefined();
});

test("a model the agent does not offer fails the start and frees the folder", async () => {
  const { manager } = setup();
  expect(manager.start({ project: "p", role: "worker", cwd: dir, choice: { ...choice, model: "nope" } })).rejects.toThrow(/no model nope/);
  await Bun.sleep(100);
  const info = await manager.start({ project: "p", role: "worker", cwd: dir, choice });
  expect(info.state).toBe("idle");
});

test("a read-only chat can be allowed to make changes and keeps its conversation", async () => {
  const { manager, events } = setup();
  const info = await manager.start({ project: "p", role: "chat", cwd: dir, choice });
  const session = manager.require(info.id);
  await session.prompt("env");
  expect(session.lastReply()).toBe("RO=1");

  expect(readFileSync(log, "utf8")).toContain("read-only for now");
  await session.prompt("env");
  expect(readFileSync(log, "utf8").match(/read-only for now/g)?.length).toBe(1); // only on the first prompt

  await session.allowChanges();
  expect(session.info.role).toBe("free");
  expect(session.info.state).toBe("idle");
  const calls = readFileSync(log, "utf8");
  expect(calls).toContain('session/load {"sessionId":"fake-1"');
  expect(calls).toContain('session/set_mode {"sessionId":"fake-1","modeId":"auto"}');
  // The replayed conversation is not stored again.
  expect(events.some((e) => e.event.type === "agent-text" && e.event.text === "replayed history")).toBe(false);
  expect(events.some((e) => e.event.type === "role" && e.event.role === "free")).toBe(true);

  await session.prompt("env");
  expect(session.lastReply()).toBe("RO=");
  expect(readFileSync(log, "utf8")).toContain("the user allowed changes");
  // The note is for the agent only: the user's message is stored as typed.
  expect(events.filter((e) => e.event.type === "user").every((e) => e.event.type === "user" && e.event.text === "env")).toBe(true);
  expect(manager.get(info.id)).toBeDefined();
});

test("only an idle read-only chat can be allowed to make changes", async () => {
  const { manager } = setup();
  const info = await manager.start({ project: "p", role: "worker", cwd: dir, choice });
  await expect(manager.require(info.id).allowChanges()).rejects.toThrow("only a read-only chat");
});
