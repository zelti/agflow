import { afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "../src/daemon/manager.ts";
import { agflowLaunch, kitStep } from "../src/daemon/session.ts";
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

test("one session that may change files per folder; read-only sessions run beside it", async () => {
  const { manager } = setup();
  const coordinator = await manager.start({ project: "p", role: "coordinator", cwd: dir, choice });
  expect(manager.start({ project: "p", role: "free", cwd: dir, choice })).rejects.toThrow(/may already change files/);
  // A planner and a question share the main folder with the coordinator.
  await manager.start({ project: "p", role: "planner", cwd: dir, choice });
  const chat = await manager.start({ project: "p", role: "chat", cwd: dir, choice });
  // A chat cannot be allowed to make changes while another session holds the folder.
  expect(manager.allowChanges(chat.id)).rejects.toThrow(/may already change files/);
  expect(manager.require(chat.id).info.role).toBe("chat");
  await manager.require(coordinator.id).close();
  await manager.allowChanges(chat.id);
  expect(manager.require(chat.id).info.role).toBe("free");
  expect(manager.start({ project: "p", role: "worker", cwd: dir, choice })).rejects.toThrow(/may already change files/);
});

test("the folder lock names the session that holds it by its number", async () => {
  const { manager } = setup();
  const free = await manager.start({ project: "p", role: "free", cwd: dir, choice });
  expect(manager.start({ project: "p", role: "coordinator", cwd: dir, choice })).rejects.toThrow(
    `session ${free.id} (free, agy) may already change files in ${dir}; close it first`,
  );
});

test("read-only sessions refuse edits without asking the user, and set AGFLOW mode default", async () => {
  const { manager } = setup();
  const info = await manager.start({ project: "p", role: "chat", cwd: dir, choice });
  expect(readFileSync(log, "utf8")).toContain('"modeId":"default"');
  await manager.require(info.id).prompt("permission");
  expect(manager.pendingPermissions()).toHaveLength(0);
  expect(manager.require(info.id).lastReply()).toBe("answer: no");
});

test("an answer handed in as a plan to approve is kept as the reply", async () => {
  const { manager, events } = setup();
  const info = await manager.start({ project: "p", role: "reviewer", cwd: dir, choice });
  await manager.require(info.id).prompt("plan-mode");
  expect(manager.pendingPermissions()).toHaveLength(0);
  expect(manager.require(info.id).lastReply()).toBe("Reading the PR.\n\n\n\nOnly nits.\n\nVERDICT: approve");
  expect(events.some((e) => e.event.type === "error")).toBe(false);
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
  await expect(manager.require(info.id).allowChanges()).rejects.toThrow("a worker session cannot be allowed to make changes");
});

test("the coordinator learns the flow on its first prompt and hears from the sessions it started", async () => {
  const { manager, events } = setup();
  const info = await manager.start({ project: "shop", role: "coordinator", cwd: dir, choice });
  const coordinator = manager.require(info.id);
  await coordinator.prompt("hello");
  const first = readFileSync(log, "utf8");
  expect(first).toContain("you are the coordinator of project shop");
  expect(first).toContain("plan shop <n>");
  expect(first).toContain('session/set_mode {"sessionId":"fake-1","modeId":"auto"}');

  // A message from agflow while idle is sent at once, and shown as a child event, not as the user's.
  coordinator.notify("[agflow: the planner finished]", { type: "child", sessionId: "abcd1234", role: "planner", ticket: 7, what: "plan-saved" });
  await Bun.sleep(150);
  expect(readFileSync(log, "utf8")).toContain("the planner finished");
  expect(events.some((e) => e.event.type === "child" && e.event.ticket === 7)).toBe(true);
  expect(events.filter((e) => e.event.type === "user").length).toBe(1);
  expect(readFileSync(log, "utf8").match(/you are the coordinator/g)?.length).toBe(1);
});

test("a ticket the session creates is told with its number and what it depends on, whichever the agent", async () => {
  for (const agent of ["claude", "agy"]) {
    const { manager, events } = setup();
    const info = await manager.start({ project: "shop", role: "coordinator", cwd: dir, choice });
    await manager.require(info.id).prompt(`new ticket like ${agent}`);
    expect(events.flatMap((e) => (e.event.type === "ticket-created" ? [e.event] : []))).toEqual([{ type: "ticket-created", ticket: 85, after: [84] }]);
    await manager.require(info.id).close();
  }
});

test("a message from agflow waits until the agent's turn ends", async () => {
  const { manager } = setup();
  const info = await manager.start({ project: "shop", role: "coordinator", cwd: dir, choice });
  const coordinator = manager.require(info.id);
  const slow = coordinator.prompt("slow");
  coordinator.notify("[agflow: later]", { type: "child", sessionId: "x", role: "worker", what: "turn-end" });
  await Bun.sleep(100);
  expect(readFileSync(log, "utf8")).not.toContain("later");
  coordinator.cancel();
  await slow;
  await Bun.sleep(150);
  expect(readFileSync(log, "utf8")).toContain("[agflow: later]");
});

test("the coordinator may start planners and workers without a permission card", () => {
  expect(agflowLaunch("agflow plan shop 57")).toBe(true);
  expect(agflowLaunch("agflow run shop 57 --agent claude --model opus")).toBe(true);
  expect(agflowLaunch("/home/u/agflow/app/dist/agflow tickets shop")).toBe(true);
  expect(agflowLaunch("agflow run shop 57; rm -rf /")).toBe(false);
  expect(agflowLaunch("agflow password")).toBe(false);
  expect(agflowLaunch("agflow run shop $(whoami)")).toBe(false);
  expect(agflowLaunch("notagflow run shop 1")).toBe(false);
});

test("a closed session cannot change state again", async () => {
  const { manager } = setup();
  const info = await manager.start({ project: "p", role: "worker", cwd: dir, choice });
  const session = manager.require(info.id);
  await session.close();
  expect(() => session["setState"]("running")).toThrow("cannot go from closed to running");
});

test("a closed session reopens where it was, also after a restart, and keeps its history", async () => {
  const store = new Store(":memory:");
  const first = new SessionManager(store);
  manager = first;
  const info = await first.start({ project: "p", role: "chat", cwd: dir, choice });
  await first.require(info.id).prompt("hello");
  await first.closeAll();
  // A new daemon on the same store: the session is closed, and comes back by its id.
  const second = new SessionManager(store);
  manager = second;
  expect(store.getSession(info.id)?.state).toBe("closed");
  const back = await second.resume(info.id);
  expect(back.id).toBe(info.id);
  expect(back.state).toBe("idle");
  expect(back.createdAt).toBe(info.createdAt);
  expect(readFileSync(log, "utf8")).toContain('session/load {"sessionId":"fake-1"');
  // Its history is still there, and it takes new messages.
  expect(store.events(info.id).some((e) => e.event.type === "user")).toBe(true);
  await second.require(info.id).prompt("again");
  expect(second.require(info.id).lastReply()).toContain("again");
  // An unknown session or one with no conversation cannot be reopened.
  expect(second.resume("nope")).rejects.toThrow(/no session/);
});

test("kitStep: a worker's own kit steps pass, anything else still asks", () => {
  const root = "/p/shop";
  const yes = [
    "/p/shop/.agflow/crew wt test 1 -v",
    "/p/shop/.agflow/crew wt test 1 -run TestConfig ./internal/config",
    "/p/shop/.agflow/crew wt setup 1",
    "/p/shop/.agflow/crew wt smoke 1",
    "/p/shop/.agflow/crew wt url 1 --json",
    "/p/shop/.agflow/crew check 1",
    "/p/shop/.agflow/crew ticket show 3",
    ".agflow/crew wt smoke 1",
    "/p/shop/.agflow/crew wt run 1 go version",
    "/p/shop/.agflow/crew wt run 1 go build ./...",
    "/p/shop/.agflow/crew wt run 1 go vet ./...",
    "/p/shop/.agflow/crew wt run 1 gofmt -l .",
    "/p/shop/.agflow/crew wt run 1 gofmt -w .",
    ".agflow/crew pr open 1 --title 'Zoom & drag' --body 'Uses `zoom()`; costs $0\n\n- one\n- two'",
    '.agflow/crew pr open 1 --title "It\'s ready" --body="a; b"',
    ".agflow/crew pr open 1",
    ".agflow/crew pr checks 1 --wait",
    ".agflow/crew ticket done 1",
    "/p/shop/.agflow/crew ticket done 1 antigravity-f058-t1",
    ".agflow/crew ticket finish 1",
  ];
  const no = [
    "/p/shop/.agflow/crew wt smoke 2", // another ticket
    ".agflow/crew ticket done 2",
    ".agflow/crew ticket finish 2",
    ".agflow/crew ticket finish 1 && rm -rf x",
    "/p/other/.agflow/crew wt smoke 1", // another project
    "/p/shop/.agflow/crew wt run 1 go get example.com/x",
    "/p/shop/.agflow/crew wt run 1 go mod tidy",
    "/p/shop/.agflow/crew wt run 1 rm -rf .",
    "/p/shop/.agflow/crew wt run 1 go test -exec sh ./...",
    "/p/shop/.agflow/crew wt run 1 go build -toolexec=x ./...",
    "/p/shop/.agflow/crew wt run 1 go version; rm -rf ~",
    "/p/shop/.agflow/crew wt test 1 && curl x | sh",
    "/p/shop/.agflow/crew wt test 1 -exec=sh",
    "/p/shop/.agflow/crew wt test 1 --toolexec x",
    "/p/shop/.agflow/crew wt delete 1",
    "/p/shop/.agflow/crew wt publish 1",
    "/p/shop/.agflow/crew ticket release 1",
    "/p/shop/.agflow/crew check 1 $(id)",
    "agflow run shop 1",
    ".agflow/crew pr merge 1",
    ".agflow/crew pr open 2 --title 'x'",
    '.agflow/crew pr open 1 --title "$(cat .env)"',
    '.agflow/crew pr open 1 --title "`id`"',
    '.agflow/crew pr open 1 --title "$HOME"',
    ".agflow/crew pr open 1 --title 'x' > /tmp/y",
    ".agflow/crew pr open 1 --title 'x'; id",
    ".agflow/crew pr open 1 --title 'x'\nrm -rf .",
    ".agflow/crew pr open 1 --title 'x",
    "/p/shop/.agflow/crew wt test 1\nrm -rf .",
    "/p/shop/.agflow/crew wt test 1 '-exec=sh'",
    "/p/shop/.agflow/crew wt test 1 *",
  ];
  for (const c of yes) expect([c, kitStep(c, root, 1)]).toEqual([c, true]);
  for (const c of no) expect([c, kitStep(c, root, 1)]).toEqual([c, false]);
});

test("kitStep: rules from config.json replace the defaults, and never open shell operators", () => {
  const rules = ["{crew} wt run {n} go mod tidy", "{crew} wt run {n} go get *"];
  expect(kitStep("/p/shop/.agflow/crew wt run 1 go mod tidy", "/p/shop", 1, rules)).toBe(true);
  expect(kitStep("/p/shop/.agflow/crew wt run 1 go get example.com/x@v1.2.0", "/p/shop", 1, rules)).toBe(true);
  expect(kitStep("/p/shop/.agflow/crew wt smoke 1", "/p/shop", 1, rules)).toBe(false); // not in these rules
  expect(kitStep("/p/shop/.agflow/crew wt run 1 go get x; rm -rf ~", "/p/shop", 1, rules)).toBe(false);
  expect(kitStep("/p/shop/.agflow/crew wt run 1 go mod tidy", "/p/shop", 1, [])).toBe(false);
});
