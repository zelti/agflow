// The daemon's HTTP API. In stage 1 it listens only on a Unix socket readable by the user (the CLI talks to it);
// stage 2 adds the web app, login and remote access.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Board, ProjectRegistry } from "../shared/contracts.ts";
import { AGENT_KINDS, type Project, type QuotaSnapshot, type Role, type SessionInfo, type StoredEvent } from "../shared/types.ts";
import { policy } from "../shared/roles.ts";
import { driverFor } from "./agents/index.ts";
import { spawnSync } from "node:child_process";
import { installedKit, kitConf, kitVersion, projectKit } from "../shared/kit.ts";
import { parseAgentsFlowConf } from "./projects.ts";
import { chooseModel, loadConfig } from "./config.ts";
import { getKitStatus, installGlobalKit, latestKitVersion, updateProjectKit } from "./kit.ts";
import type { SessionManager } from "./manager.ts";

z.config({ jitless: true });

export interface ServerDeps {
  manager: SessionManager;
  projects: ProjectRegistry;
  board: Board;
  /** Latest quota per pool, kept by the daemon. */
  quota(): QuotaSnapshot[];
}

const StartBody = z.object({
  project: z.string(),
  role: z.enum(["chat", "free", "coordinator", "planner", "worker"]),
  ticket: z.number().int().positive().optional(),
  agent: z.enum(AGENT_KINDS).optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  prompt: z.string().optional(),
  /** The session that asks for this one (agflow plan/run run by a coordinator, from AF_SESSION_ID). */
  parent: z.string().optional(),
});
const PromptBody = z.object({ text: z.string().min(1) });
const AnswerBody = z.object({ decision: z.enum(["allow", "allow-always", "deny"]) });

/** Lowest agflow version whose command guard enforces read-only sessions for Antigravity. */
const READ_ONLY_GUARD_VERSION = [1, 5, 0];

export function createApp(deps: ServerDeps): Hono {
  const { manager, projects, board } = deps;
  const app = new Hono();

  app.onError((error, c) => c.json({ error: error.message }, 400));

  /** Tells the session that started `child` what happened to it, as a message to its agent. */
  const tellParent = (child: SessionInfo, what: "plan-saved" | "turn-end" | "closed" | "failed") => {
    const parent = child.parent ? manager.get(child.parent) : undefined;
    if (!parent) return;
    const name = `${child.role} session ${child.id}${child.ticket ? ` for ticket #${child.ticket}` : ""}`;
    const text = {
      "plan-saved": `[agflow: the ${name} finished; its plan is saved as a comment on the ticket. Read it, summarize it for the user and ask who should build it.]`,
      "turn-end": `[agflow: the ${name} ended its turn: it may have finished (look for its PR in .agflow/crew ticket show ${child.ticket ?? "<n>"}) or be waiting for an answer in its own session. Tell the user briefly.]`,
      closed: `[agflow: the ${name} was closed. Tell the user briefly.]`,
      failed: `[agflow: the ${name} failed. Tell the user briefly; its session in the panel shows the error.]`,
    }[what];
    parent.notify(text, { type: "child", sessionId: child.id, role: child.role, ...(child.ticket ? { ticket: child.ticket } : {}), what });
  };
  manager.subscribe(({ sessionId, event }) => {
    // The closed/failed state is emitted before the manager forgets the session, so it is still found here.
    const child = manager.get(sessionId)?.info;
    if (!child?.parent) return;
    // A planner's end is told once its plan is saved on the ticket.
    if (event.type === "turn-end" && policy(child.role).reportsTurnEnd && !policy(child.role).savesPlan) tellParent(child, "turn-end");
    if (event.type === "state" && (event.state === "closed" || event.state === "failed")) tellParent(child, event.state);
  });

  // Each project with the kit version of its main folder; kitLatest is the version of the agflow
  // checkout that update.sh would install.
  const withKit = async () => (await projects.list()).map((p) => ({ ...p, kitVersion: kitVersion(p.path) }));

  app.get("/status", async (c) =>
    c.json({
      projects: await withKit(),
      kitLatest: latestKitVersion(),
      kitInstalled: installedKit(),
      sessions: manager.list().filter((s) => s.state !== "closed" && s.state !== "failed"),
      permissions: manager.pendingPermissions(),
      quota: deps.quota(),
    }),
  );

  app.get("/kit", async (c) => c.json(await getKitStatus(await projects.list())));
  app.post("/kit/install", async (c) => c.json(await installGlobalKit()));

  app.get("/projects", async (c) => c.json(await withKit()));
  app.post("/projects", async (c) => {
    const body = z.object({ path: z.string(), name: z.string().optional() }).parse(await c.req.json());
    return c.json(await projects.add(body.path, body.name));
  });
  app.delete("/projects/:name", async (c) => {
    await projects.remove(c.req.param("name"));
    return c.json({ ok: true });
  });

  app.post("/projects/:name/kit-update", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    const raw: unknown = await c.req.json().catch(() => ({}));
    const body = z.object({ noMerge: z.boolean().optional() }).parse(raw);
    return c.json(await updateProjectKit(project, { ...(body.noMerge ? { noMerge: true } : {}) }));
  });

  /** The main folder's branch and uncommitted changes: a free session works there, and worktrees start from it. */
  app.get("/projects/:name/folder", async (c) => c.json(mainFolderState((await requireProject(projects, c.req.param("name"))).path)));

  app.get("/projects/:name/tickets", async (c) => c.json(await board.available(await requireProject(projects, c.req.param("name")))));

  app.get("/sessions", (c) => c.json(manager.list()));

  app.post("/sessions", async (c) => {
    const body = StartBody.parse(await c.req.json());
    const project = await requireProject(projects, body.project);
    const choice = chooseModel(body.role, loadConfig(), {
      ...(body.agent ? { agent: body.agent } : {}),
      ...(body.model ? { model: body.model } : {}),
      ...(body.effort ? { effort: body.effort } : {}),
    });
    const rules = policy(body.role);
    const driver = driverFor(choice.agent);
    if (driver.readOnlyNeedsGuard && !rules.writes) requireReadOnlyGuard(project);

    let cwd = project.path;
    let prompt = body.prompt;
    if (rules.ticket) {
      if (!body.ticket) throw new Error(`a ${body.role} session needs a ticket number`);
      prompt ??= defaultPrompt(body.role, body.ticket);
    }
    const id = randomUUID().slice(0, 8);
    if (rules.worktree && body.ticket) {
      // The ticket is claimed and its worktree created before the agent starts, so the agent begins inside it.
      // Session name as core/lib.sh builds it: <agent>-<first 4 chars of the session id>-t<ticket>.
      const ticket = await board.show(project, body.ticket);
      const name = `${driver.sessionPrefix}-${id.slice(0, 4)}-t${body.ticket}`;
      cwd = await board.take(project, body.ticket, name, `feat/${body.ticket}-${slug(ticket.title)}`);
    }

    const ticket = body.ticket;
    const parent = body.parent && manager.get(body.parent) ? body.parent : undefined;
    const info = await manager.start({ id, project: project.name, role: body.role, cwd, choice, ...(ticket ? { ticket } : {}), ...(parent ? { parent } : {}) });
    const session = manager.require(info.id);
    if (prompt) {
      void session
        .prompt(prompt)
        .then(async () => {
          // The planner is read-only, so agflow saves its plan to the ticket.
          const reply = session.lastReply();
          if (rules.savesPlan && ticket && reply) {
            await board.comment(project, ticket, reply);
            session.emit({ type: "agent-text", text: `\n\n[agflow: plan saved as a comment on ticket #${ticket}]` });
            tellParent(session.info, "plan-saved");
          } else if (rules.savesPlan) tellParent(session.info, "turn-end");
        })
        .catch((error: unknown) => session.emit({ type: "error", message: error instanceof Error ? error.message : String(error) }));
    }
    return c.json(info);
  });

  app.get("/sessions/:id", (c) => {
    const session = manager.get(c.req.param("id"));
    if (!session) return c.json({ error: `no live session ${c.req.param("id")}` }, 404);
    return c.json({ ...session.info, permissions: session.pendingPermissions(), lastSeq: manager.history(session.info.id).at(-1)?.seq ?? 0 });
  });

  app.post("/sessions/:id/prompt", async (c) => {
    const { text } = PromptBody.parse(await c.req.json());
    const session = manager.require(c.req.param("id"));
    if (session.busy) throw new Error(`session ${session.info.id} is busy; wait for the turn to end or cancel it`);
    void session.prompt(text).catch(() => {});
    return c.json({ ok: true });
  });

  app.post("/sessions/:id/cancel", (c) => {
    manager.require(c.req.param("id")).cancel();
    return c.json({ ok: true });
  });

  /** Closes the session, so the conversation can be opened in the agent's own app. */
  /** A read-only chat may make changes from now on; the conversation goes on in the same session. */
  app.post("/sessions/:id/allow-changes", async (c) => {
    return c.json(await manager.allowChanges(c.req.param("id")));
  });

  app.post("/sessions/:id/release", async (c) => {
    const session = manager.require(c.req.param("id"));
    await session.close();
    return c.json({ ok: true, agent: session.info.choice.agent, acpSessionId: session.info.acpSessionId, cwd: session.info.cwd });
  });

  /** Events as NDJSON. With follow=1 the response stays open and streams new events until the session ends. */
  app.get("/sessions/:id/events", (c) => eventStream(c, deps.manager));

  app.get("/permissions", (c) => c.json(manager.pendingPermissions()));
  app.post("/permissions/:id", async (c) => {
    const { decision } = AnswerBody.parse(await c.req.json());
    const id = c.req.param("id");
    const request = manager.pendingPermissions().find((r) => r.id === id);
    if (!request) throw new Error(`no pending permission request ${id}`);
    const kinds = decision === "allow" ? ["allow_once"] : decision === "allow-always" ? ["allow_always", "allow_once"] : ["reject_once", "reject_always"];
    // Never pick an option that turns off the agent's permission checks (Claude's "bypass permissions").
    const safe = request.options.filter((o) => !/bypass/i.test(`${o.optionId} ${o.name}`));
    const option = kinds.map((k) => safe.find((o) => o.kind === k)).find((o) => o !== undefined);
    manager.resolvePermission(id, option?.optionId);
    return c.json({ ok: true, option: option?.name ?? "cancelled" });
  });

  return app;
}

function eventStream(c: Context, manager: SessionManager): Response {
  const id = c.req.param("id") ?? "";
  const after = Number(c.req.query("after") ?? "0") || 0;
  const follow = c.req.query("follow") === "1";
  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    unsubscribe();
    if (heartbeat) clearInterval(heartbeat);
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: StoredEvent) => controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      const finished = (state: SessionInfo["state"] | undefined) => state === "closed" || state === "failed";
      let last = after;
      // Subscribe before reading the history, then skip duplicates by sequence number.
      const live: StoredEvent[] = [];
      let replaying = true;
      if (follow) {
        unsubscribe = manager.subscribe((event) => {
          if (event.sessionId !== id) return;
          if (replaying) return void live.push(event);
          if (event.seq <= last) return;
          last = event.seq;
          send(event);
          if (event.event.type === "state" && finished(event.event.state)) {
            stop();
            controller.close();
          }
        });
        // An empty line every few seconds keeps idle connections open; clients skip empty lines.
        heartbeat = setInterval(() => controller.enqueue(encoder.encode("\n")), 5000);
      }
      for (const event of manager.history(id, after)) {
        send(event);
        last = event.seq;
      }
      replaying = false;
      for (const event of live) if (event.seq > last) (send(event), (last = event.seq));
      if (!follow || !manager.get(id)) {
        stop();
        controller.close();
      }
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
}

export interface FolderState {
  branch: string;
  /** The branch the main folder should stay on (INTEGRATION_BRANCH, develop by default). */
  expected: string;
  /** Files with uncommitted changes (git status --porcelain), not counting untracked ignored ones. */
  changed: number;
  /** Commits on the remote branch the folder does not have yet (after a quick fetch); 0 when unknown. */
  behind: number;
}

function mainFolderState(path: string): FolderState {
  const git = (args: string[], timeout = 5000) =>
    spawnSync("git", ["-C", path, ...args], { encoding: "utf8", timeout }).stdout?.trim() ?? "";
  let expected = "develop";
  let remote = "origin";
  try {
    const conf = parseAgentsFlowConf(readFileSync(kitConf(path), "utf8"));
    expected = conf["INTEGRATION_BRANCH"]?.trim() || "develop";
    remote = conf["REMOTE"]?.trim() || "origin";
  } catch {
    // No readable conf: keep the defaults.
  }
  const branch = git(["branch", "--show-current"]) || git(["rev-parse", "--short", "HEAD"]);
  const status = git(["status", "--porcelain"]);
  let behind = 0;
  if (branch === expected) {
    git(["fetch", "--quiet", remote, expected], 10000);
    behind = Number.parseInt(git(["rev-list", "--count", `HEAD..${remote}/${expected}`]), 10) || 0;
  }
  return { branch, expected, changed: status ? status.split("\n").length : 0, behind };
}

async function requireProject(projects: ProjectRegistry, name: string): Promise<Project> {
  const project = await projects.get(name);
  if (!project) throw new Error(`no project ${name}; add it with: agflow project add <path>`);
  return project;
}

function requireReadOnlyGuard(project: Project): void {
  const info = projectKit(project.path);
  const version = info.layout === "global" ? (installedKit() ?? "0") : (info.version ?? "0");
  const parts = version.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const have = parts[i] ?? 0;
    const need = READ_ONLY_GUARD_VERSION[i] ?? 0;
    if (have > need) return;
    if (have < need) {
      const hint =
        info.layout === "global"
          ? "Run `agflow kit install` to install the global kit, or use --agent claude."
          : "Run agflow's update.sh in the project, or use --agent claude.";
      throw new Error(
        `${project.name} has agflow ${version}; read-only Antigravity sessions need ${READ_ONLY_GUARD_VERSION.join(".")} or later ` +
          `(its command guard enforces them). ${hint}`,
      );
    }
  }
}

function defaultPrompt(role: Role, ticket: number): string {
  if (role === "planner") {
    return `Plan ticket #${ticket} with the plan skill. This session is read-only: do not edit files or the board. ` +
      "Reply with the plan and the estimate block; agflow saves them to the ticket.";
  }
  return `Work on ticket #${ticket}. agflow already took it and created this worktree; you are inside it. ` +
    "Follow AGENTS.md: implement the ticket, run the checks, and finish the ticket as the rules say.";
}

function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40)
      .replace(/-$/, "") || "ticket"
  );
}
