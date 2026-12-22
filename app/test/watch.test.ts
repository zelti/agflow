import { afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../src/daemon/bus.ts";
import { SessionManager } from "../src/daemon/manager.ts";
import { Store } from "../src/daemon/store.ts";
import { watchRuns } from "../src/daemon/watch.ts";
import type { ModelChoice, QuotaSnapshot, StoredEvent } from "../src/shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "agflow-watch-"));
const choice: ModelChoice = { agent: "agy", pool: "agy:gemini", model: "gemini-4-hydrogen-medium" };
let manager: SessionManager | undefined;

beforeAll(() => {
  process.env.AGFLOW_AGY_ACP = join(import.meta.dir, "fake-agent.ts");
});
afterEach(async () => {
  await manager?.closeAll();
});

const snap = (five: number): QuotaSnapshot => ({
  pool: "agy:gemini", fiveHourRemaining: five, weeklyRemaining: 1, readAt: new Date().toISOString(), source: "agy-usage",
});

function setup(toolCalls = 3) {
  const bus = new Bus();
  manager = new SessionManager(new Store(":memory:"), () => {}, bus);
  let quota: QuotaSnapshot[] = [snap(0.9)];
  const events: StoredEvent[] = [];
  manager.subscribe((e) => events.push(e));
  watchRuns(manager, bus, () => quota, { toolCalls, quotaShare: 0.25 });
  return { bus, manager, events, setQuota: (q: QuotaSnapshot[]) => (quota = q) };
}

test("the bus delivers to every subscriber and survives a broken one", () => {
  const bus = new Bus<{ ping: number }>();
  const got: number[] = [];
  bus.on("ping", () => {
    throw new Error("broken");
  });
  const off = bus.on("ping", (n) => got.push(n));
  bus.emit("ping", 1);
  off();
  bus.emit("ping", 2);
  expect(got).toEqual([1]);
});

test("pauses a run when its pool runs out", async () => {
  const { bus, manager, events, setQuota } = setup();
  const info = await manager.start({ project: "p", role: "worker", cwd: dir, choice });
  const session = manager.require(info.id);
  session.emit({ type: "user", text: "go" });
  session["info"].state = "running";
  setQuota([snap(0.01)]);
  bus.emit("quota.updated", snap(0.01));
  const paused = events.map((e) => e.event).filter((e) => e.type === "paused");
  expect(paused).toEqual([{ type: "paused", reason: "quota", detail: "agy:gemini is spent", pool: "agy:gemini" }]);
});

test("the brake trips on too many tool calls, or too much quota in one run, once per run", async () => {
  const { bus, manager, events } = setup(3);
  const info = await manager.start({ project: "p", role: "worker", cwd: dir, choice });
  const session = manager.require(info.id);
  session.emit({ type: "user", text: "go" });
  for (const id of ["a", "b", "c", "c", "d", "e"]) session.emit({ type: "tool", toolCallId: id, title: id });
  let paused = events.map((e) => e.event).filter((e) => e.type === "paused");
  expect(paused).toHaveLength(1);
  expect(paused[0]).toMatchObject({ reason: "brake", detail: "4 tool calls in this run" });

  session.emit({ type: "user", text: "go on" });
  session["info"].state = "running";
  bus.emit("quota.updated", snap(0.5));
  paused = events.map((e) => e.event).filter((e) => e.type === "paused");
  expect(paused).toHaveLength(2);
  expect(paused[1]).toMatchObject({ reason: "brake", detail: "this run used 40% of agy:gemini" });
});

test("a quota error from the agent pauses the run", async () => {
  const { manager, events } = setup();
  const info = await manager.start({ project: "p", role: "worker", cwd: dir, choice });
  manager.require(info.id).emit({ type: "error", message: "RESOURCE_EXHAUSTED: usage limit reached" });
  expect(events.map((e) => e.event).find((e) => e.type === "paused")).toMatchObject({ reason: "quota" });
});
