// The daemon's HTTP API. In stage 1 it listens only on a Unix socket readable by the user (the CLI talks to it);
// stage 2 adds the web app, login and remote access.

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Board, ProjectRegistry, Ticket } from "../shared/contracts.ts";
import { AGENT_KINDS, ROLES, type ModelChoice, type Pool, type Project, type QuotaSnapshot, type Role, type SessionInfo, type StoredEvent } from "../shared/types.ts";
import { policy } from "../shared/roles.ts";
import { driverFor } from "./agents/index.ts";
import { ESTIMATE_FORMAT, parseEstimate, suggest, type Estimate } from "../shared/balancer.ts";
import { ticketDetail } from "../shared/ticket-text.ts";
import { execFile, spawnSync } from "node:child_process";
import { installedKit, kitConf, kitVersion, projectKit } from "../shared/kit.ts";
import { readConfText } from "./projects.ts";
import { chooseModel, loadConfig, updateConfig } from "./config.ts";
import {
  describe as describeChoice,
  fixPrompt,
  mergePrompt,
  parseVerdict,
  prDiffBase,
  reviewerFor,
  reviewPrompt,
  userFixPrompt,
  userReviewsByDefault,
  type ReviewerPick,
} from "./review.ts";
import { answered, Duets } from "./duet.ts";
import { ImagesBody, readImage, saveImages } from "./images.ts";
import { closeKitPr, getKitStatus, installGlobalKit, kitUpdating, latestKitVersion, openKitPrs, updateProjectKit } from "./kit.ts";
import type { SessionManager } from "./manager.ts";
import type { Session } from "./session.ts";
import { DONE_STATES, Autopilot, AUTOPILOT_POOLS, type AutopilotRun } from "./autopilot.ts";
import type { AutopilotNotice, WaitReason } from "../shared/autopilot.ts";
import type { SyncResult } from "../shared/sync.ts";
import { commentPr } from "../kit/host.ts";
import { escalationPlanner, escalationPrompt, needsUser, openPrOf, resumePrompt, workerOutcome } from "./escalate.ts";

z.config({ jitless: true });

export interface ServerDeps {
  manager: SessionManager;
  projects: ProjectRegistry;
  board: Board;
  /** Latest quota per pool, kept by the daemon. */
  quota(): QuotaSnapshot[];
  /** Labels of the agents whose login stopped working (see AgentDriver.signedIn). */
  signedOut?(): string[];
  /** The autopilot's news, for the user's phone. */
  notify?(notice: AutopilotNotice): void;
  /** Checks the autopilot's per-ticket time limit on a clock (the daemon; not the tests). */
}

const FixBody = z.object({ text: z.string().trim().min(1).max(4000) });
/** A model picked by hand; empty, agflow suggests one. */
const PickBody = z.object({ agent: z.enum(AGENT_KINDS).optional(), model: z.string().optional(), effort: z.string().optional() });
const StartBody = z.object({
  project: z.string(),
  role: z.enum(ROLES),
  ticket: z.number().int().positive().optional(),
  agent: z.enum(AGENT_KINDS).optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  prompt: z.string().optional(),
  /** Pictures that go with the prompt. */
  images: ImagesBody.optional(),
  /** The session that asks for this one (agflow plan/run run by a coordinator, from AF_SESSION_ID). */
  parent: z.string().optional(),
  /** A worker: the user looks at its PR before the merge. Unset: by the review setting and the ticket's areas. */
  userReview: z.boolean().optional(),
  /** A question for two models: who gives the second opinion (empty: suggested, from the other company). */
  second: PickBody.optional(),
  /** What the user wants the second model to look at in a plan. */
  focus: z.string().trim().max(500).optional(),
});
const HandoffBody = z.object({ agent: z.enum(AGENT_KINDS), model: z.string().min(1), effort: z.string().optional() });
const PromptBody = z.object({ text: z.string().min(1) });
/** A message in a conversation: text, pictures, or both. */
const MessageBody = z
  .object({ text: z.string().default(""), images: ImagesBody.optional() })
  .refine((m) => m.text || m.images?.length, "an empty message");
const ReviewBody = PickBody;
const ReviewConfigBody = ReviewBody.extend({
  auto: z.boolean().optional(),
  rounds: z.number().int().min(1).max(5).optional(),
  user: z.enum(["always", "ui", "never"]).optional(),
});
const Reserve = z.record(z.enum(AUTOPILOT_POOLS as unknown as [string, ...string[]]), z.number().min(0).max(1));
const AutopilotBody = z.object({
  tickets: z.array(z.number().int().positive()).min(1).max(50),
  screens: z.enum(["each", "end"]),
  reserve: Reserve,
});
const AutopilotCheckBody = z.object({ tickets: z.array(z.number().int().positive()).min(1).max(50) });
const AnswerBody = z.object({ decision: z.enum(["allow", "allow-always", "deny"]) });

/** Lowest agflow version whose command guard enforces read-only sessions for Antigravity. */
const READ_ONLY_GUARD_VERSION = [1, 5, 0];

export function createApp(deps: ServerDeps): Hono {
  const { manager, projects, board } = deps;
  const app = new Hono();

  app.onError((error, c) => c.json({ error: error.message }, 400));

  /** Tells the session that started `child` what happened to it, as a message to its agent. */
  // `reason` is for the autopilot: why the ticket waits now, or "goes-on" when the worker is still on it.
  const tellParent = (child: SessionInfo, what: "plan-saved" | "turn-end" | "closed" | "failed", extra = "", reason: WaitReason | "goes-on" = "stopped") => {
    if (child.autopilot && what !== "plan-saved" && reason !== "goes-on") void autopilot.sessionEvent(child.id, what, extra, reason).catch(() => {});
    const parent = child.parent ? manager.get(child.parent) : undefined;
    if (!parent) return;
    const name = `${child.role} session ${child.id}${child.ticket ? ` for ticket #${child.ticket}` : ""}`;
    const text = {
      "plan-saved": `[agflow: the ${name} finished; its plan is saved as a comment on the ticket. Read it, summarize it for the user and ask who should build it.]`,
      "turn-end": `[agflow: the ${name} ended its turn: it may have finished (look for its PR in .agflow/crew ticket show ${child.ticket ?? "<n>"}) or be waiting for an answer in its own session. Tell the user briefly.]`,
      closed: `[agflow: the ${name} was closed. Tell the user briefly.]`,
      failed: `[agflow: the ${name} failed. Tell the user briefly; its session in the panel shows the error.]`,
    }[what];
    const said = extra ? `${text.slice(0, -1)}${extra}]` : text;
    parent.notify(said, { type: "child", sessionId: child.id, role: child.role, ...(child.ticket ? { ticket: child.ticket } : {}), what });
  };
  manager.subscribe(({ sessionId, event }) => {
    // The closed/failed state is emitted before the manager forgets the session, so it is still found here.
    const child = manager.get(sessionId)?.info;
    if (!child?.parent && !child?.autopilot) return;
    // A planner's end is told once its plan is saved on the ticket.
    // A turn agflow drove is judged once it ends (afterWorkerTurn), which tells the parent itself.
    if (event.type === "turn-end" && policy(child.role).reportsTurnEnd && !policy(child.role).savesPlan && !autoTurns.has(child.id)) {
      tellParent(child, "turn-end");
    }
    // A session whose turn ends are not news (a reviewer: agflow reports its verdict) is not news when it closes either.
    if (event.type === "state" && (event.state === "closed" || event.state === "failed") && policy(child.role).reportsTurnEnd) {
      tellParent(child, event.state);
    }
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
      signedOut: deps.signedOut?.() ?? [],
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

  /** The kit PRs still open, and whether one is being made: the panel keeps showing them after a reload. */
  app.get("/projects/:name/kit-prs", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    return c.json({ updating: kitUpdating(project), prs: await openKitPrs(project) });
  });
  app.post("/projects/:name/kit-prs/close", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    const { url } = z.object({ url: z.string() }).parse(await c.req.json());
    await closeKitPr(project, url);
    return c.json({ updating: kitUpdating(project), prs: await openKitPrs(project) });
  });

  /**
   * The main folder's branch and uncommitted changes: a free session works there, and worktrees start from it.
   * ?check=1 (the panel's button) asks GitHub for new commits now instead of waiting for the next check.
   */
  app.get("/projects/:name/folder", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    const [state, site] = await Promise.all([mainFolderState(project.path, c.req.query("check") === "1"), siteUrl(project, "main")]);
    return c.json({ ...state, ...(site ? { site } : {}), sync: syncs.get(project.path) ?? { running: false } });
  });

  /** Brings the main folder up to date (crew sync): the panel's Sincronizar button, and Reintentar with rebuild. */
  app.post("/projects/:name/sync", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    const { rebuild, allowLoss } = z.object({ rebuild: z.boolean().optional(), allowLoss: z.boolean().optional() }).parse(await c.req.json().catch(() => ({})));
    return c.json(await syncFolder(project, manager, { rebuild, allowLoss }));
  });

  /** The board's available tickets, each marked when agflow already has its plan (and the plan's size). */
  app.get("/projects/:name/tickets", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    return c.json(
      (await board.available(project)).map((ticket) => {
        const plan = manager.store.getPlan(project.name, ticket.number);
        if (!plan) return ticket;
        const size = parseEstimate(plan)?.size;
        return { ...ticket, planned: size ? { size } : {} };
      }),
    );
  });

  app.get("/sessions", (c) => c.json(manager.list()));

  type StartRequest = z.infer<typeof StartBody> & {
    cwd?: string;
    kitSession?: { agent: string; id: string };
    /** Called with a planner's saved plan (undefined: it gave none) instead of telling its parent (an escalation's planner). */
    onPlanSaved?: (plan: string | undefined) => void;
    /** Called with the reply of a session that saves no plan (a reviewer), undefined if its turn failed. */
    onDone?: (reply: string | undefined) => void;
    /** The autopilot run that starts it (it may work on the run's tickets). */
    autopilot?: string;
    /** The conversation it gives a second opinion to. */
    helps?: string;
    /** Per pool, the quota left under which the balancer keeps it in reserve (the run's stop line). */
    reserve?: Partial<Record<Pool, number>>;
  };

  /** Workers the autopilot stopped (its time limit): their turn end is not judged. */
  /** Workers whose current turn agflow started (not the user): their turn end is judged, and maybe escalated. */
  const autoTurns = new Set<string>();
  /** Escalations so far, per worker session. */
  const escalations = new Map<string, number>();
  /** Reviews of each worker's PR so far, and whether one approved it. */
  const reviews = new Map<string, { rounds: number; approved?: boolean }>();
  /** Workers whose PR the user looks at before the merge, and whether it is waiting for that look now. */
  const userGate = new Map<string, { waiting: boolean }>();

  /** The model review is over (or off): the user looks at the PR, or, if approved and not asked to, the worker merges. */
  const handOver = async (session: Session, project: Project, ticket: number, pr: string, review: "approved" | "changes-left" | "none", why = "") => {
    const info = session.info;
    const gate = userGate.get(info.id);
    if (gate) {
      gate.waiting = true;
      const site = await siteUrl(project, ticket);
      session.emit({ type: "your-review", pr, ...(site ? { site } : {}), review });
      tellParent(info, "turn-end", ` Its PR (${pr}) waits for the user to look at it before the merge${why}: tell the user.`);
    } else if (review === "approved") {
      driveWorker(session, project, ticket, mergePrompt(pr, why || "the reviewer"));
    } else tellParent(info, "turn-end", why || ` Its PR is open (${pr}).`);
  };

  /** Starts a review of the worker's PR by another model; its verdict goes on the PR and back to the worker. */
  const startReview = async (session: Session, project: Project, ticket: number, pr: string, pick?: ReviewerPick) => {
    const info = session.info;
    const config = loadConfig();
    const max = config.review?.rounds ?? 2;
    const state = reviews.get(info.id) ?? { rounds: 0 };
    state.rounds += 1;
    reviews.set(info.id, state);
    const round = state.rounds;
    const chosen = pick?.agent || pick?.model ? pick : config.review?.agent || config.review?.model ? config.review : undefined;
    let choice: ModelChoice;
    if (chosen) {
      choice = chooseModel("reviewer", config, {
        ...(chosen.agent ? { agent: chosen.agent } : {}),
        ...(chosen.model ? { model: chosen.model } : {}),
        ...(chosen.effort ? { effort: chosen.effort } : {}),
      });
    } else {
      const suggested = reviewerFor(info.choice, await ticketEstimate(project, ticket), deps.quota(), config.excluded ?? []);
      if (!suggested) {
        tellParent(info, "turn-end", ` Its PR is open (${pr}), but no model can review it: every pool is in reserve. Tell the user.`, "no-review");
        return;
      }
      choice = suggested.choice;
    }
    const by = describeChoice(choice);
    session.emit({ type: "agent-text", text: `\n\n[agflow: PR ${pr} goes to review by ${by} (round ${round} of ${max}).]\n\n` });
    const base = await prDiffBase(info.cwd, pr);
    await startSession({
      project: project.name,
      role: "reviewer",
      ticket,
      agent: choice.agent,
      model: choice.model,
      ...(choice.effort ? { effort: choice.effort } : {}),
      cwd: info.cwd,
      ...(info.parent ? { parent: info.parent } : {}),
      prompt: reviewPrompt(info, pr, base, round, max),
      onDone: (reply) => void afterReview(session, project, ticket, pr, by, round, max, reply),
    });
  };

  const afterReview = async (session: Session, project: Project, ticket: number, pr: string, by: string, round: number, max: number, reply: string | undefined) => {
    const info = session.info;
    if (!reply) {
      tellParent(info, "turn-end", ` Its PR is open (${pr}), but the review by ${by} gave no answer. Tell the user.`, "no-review");
      return;
    }
    await commentPr({ cwd: info.cwd, repo: "" }, pr, `**Review by ${by}** (agflow, round ${round} of ${max})\n\n${reply}`).catch((error: unknown) =>
      session.emit({ type: "agent-text", text: `\n\n[agflow: could not post the review on the PR: ${error instanceof Error ? error.message : String(error)}]\n\n` }),
    );
    const verdict = parseVerdict(reply);
    if (manager.get(info.id) !== session) return;
    if (verdict === "approve") {
      const state = reviews.get(info.id);
      if (state) state.approved = true;
      const gated = userGate.has(info.id);
      session.emit({ type: "agent-text", text: `\n\n[agflow: ${by} reviewed the PR and approved it; ${gated ? "now you look at it" : "the worker merges it"}.]\n\n` });
      await handOver(session, project, ticket, pr, "approved", gated ? "" : by);
    } else if (verdict === "changes" && round < max) {
      session.emit({ type: "agent-text", text: `\n\n[agflow: ${by} asks for changes on the PR; the worker goes on with them.]\n\n` });
      driveWorker(session, project, ticket, fixPrompt(reply, by));
    } else if (userGate.has(info.id)) {
      await handOver(session, project, ticket, pr, verdict === "changes" ? "changes-left" : "none", verdict === "changes" ? " (the model review still asks for changes: see the PR)" : "");
    } else {
      tellParent(
        info,
        "turn-end",
        verdict === "changes"
          ? ` Its PR (${pr}) still has review findings after ${max} review round(s) (see the PR): tell the user.`
          : ` Its PR (${pr}) was reviewed by ${by}, but the review has no verdict (see the PR). Tell the user.`,
        verdict === "changes" ? "review" : "no-review",
      );
    }
  };

  /** Runs one agflow-driven turn of a worker, then judges where it left the ticket. */
  const driveWorker = (session: Session, project: Project, ticket: number, prompt: string) => {
    autoTurns.add(session.info.id);
    void session
      .prompt(prompt)
      .then(() => afterWorkerTurn(session, project, ticket))
      .catch((error: unknown) => {
        autoTurns.delete(session.info.id);
        session.emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
      });
  };

  const afterWorkerTurn = async (session: Session, project: Project, ticket: number) => {
    const info = session.info;
    let pr: string | undefined;
    const outcome = await workerOutcome(ticket, {
      board: () => board.summary(project),
      openPr: async () => (pr = await openPrOf(info.cwd, projectRepo(project.path))),
    }).catch(() => "unknown" as const);
    // A PR agflow's worker just opened (or updated after a review) goes to review, unless that is turned off.
    if (outcome === "pr-open" && pr && manager.get(info.id) === session) {
      const review = loadConfig().review;
      const state = reviews.get(info.id) ?? { rounds: 0 };
      if ((review?.auto ?? true) && !state.approved && state.rounds < (review?.rounds ?? 2)) {
        autoTurns.delete(info.id);
        await startReview(session, project, ticket, pr).catch((error: unknown) =>
          tellParent(info, "turn-end", ` Its PR is open (${pr}), but the review could not start (${error instanceof Error ? error.message : String(error)}). Tell the user.`, "no-review"),
        );
        return;
      }
      // No (more) model review: a PR the user looks at waits for them.
      if (userGate.has(info.id)) {
        autoTurns.delete(info.id);
        await handOver(session, project, ticket, pr, state.approved ? "approved" : state.rounds ? "changes-left" : "none");
        return;
      }
    }
    const max = loadConfig().escalations ?? 2;
    const round = (escalations.get(info.id) ?? 0) + 1;
    if (outcome !== "stuck" || round > max || manager.get(info.id) !== session) {
      autoTurns.delete(info.id);
      const why =
        outcome === "stuck"
          ? ` It still has not finished after ${max} escalation(s) to a planner: tell the user it needs them.`
          : outcome === "blocked"
            ? " It is blocked on a question for the user (see the ticket)."
            : "";
      tellParent(info, "turn-end", why, outcome === "stuck" ? "stuck" : outcome === "blocked" ? "question" : "stopped");
      return;
    }
    escalations.set(info.id, round);
    const config = loadConfig();
    const planner = escalationPlanner(info, await ticketEstimate(project, ticket), deps.quota(), config.excluded ?? []);
    if (!planner) {
      autoTurns.delete(info.id);
      tellParent(info, "turn-end", " It did not finish, and no planner can help: every pool is in reserve. Tell the user.", "quota");
      return;
    }
    session.emit({
      type: "agent-text",
      text: `\n\n[agflow: the ticket is not finished; calling in a planner (${planner.line}; ${planner.reasons.join("; ")}). Escalation ${round} of ${max}.]\n\n`,
    });
    const context = handoffSummary(info, session.lastReply(), manager.store.getPlan(project.name, ticket)).split("\n").slice(3).join("\n");
    await startSession({
      project: project.name,
      role: "planner",
      ticket,
      agent: planner.choice.agent,
      model: planner.choice.model,
      ...(planner.choice.effort ? { effort: planner.choice.effort } : {}),
      ...(info.parent ? { parent: info.parent } : {}),
      prompt: escalationPrompt(info, round, max, context),
      onPlanSaved: (plan) => {
        if (manager.get(info.id) !== session) return;
        if (!plan) {
          autoTurns.delete(info.id);
          tellParent(info, "turn-end", " It did not finish, and the planner called in gave no plan. Tell the user.");
          return;
        }
        if (needsUser(plan)) {
          autoTurns.delete(info.id);
          session.emit({ type: "agent-text", text: `\n\n[agflow: the planner says only you can unblock this ticket; its answer is on the ticket. The worker waits.]\n\n` });
          tellParent(info, "turn-end", " It did not finish, and the planner called in says only the user can unblock it (see its answer on the ticket): tell the user what it asks.", "question");
          return;
        }
        tellParent(info, "turn-end", ` It did not finish, so a ${planner.choice.agent} ${planner.choice.model} planner revised the plan (escalation ${round} of ${max}) and the worker goes on with it; no need to tell the user yet.`, "goes-on");
        driveWorker(session, project, ticket, resumePrompt(plan));
      },
    }).catch((error: unknown) => {
      autoTurns.delete(info.id);
      tellParent(info, "turn-end", ` It did not finish, and the planner could not start (${error instanceof Error ? error.message : String(error)}). Tell the user.`);
    });
  };

  /**
   * Starts a session. A planner or worker with no agent or model given gets the balancer's suggestion (estimate +
   * quota); otherwise config.json and the defaults decide. `cwd` (a handoff) reuses a worktree that is already taken.
   */
  const startSession = async (body: StartRequest): Promise<SessionInfo> => {
    const project = await requireProject(projects, body.project);
    if (body.role === "reviewer" && !body.onDone) throw new Error("a review starts from a worker's session: POST /sessions/<id>/review");
    const rules = policy(body.role);
    // A ticket in a live autopilot run is the run's: no plan or run by hand (agflow's own reviews and escalations go on).
    if (body.ticket && !body.autopilot && !body.onPlanSaved && !body.onDone && !body.cwd && (body.role === "planner" || body.role === "worker")) {
      const run = autopilot.holder(project.name, body.ticket);
      if (run) throw new Error(`#${body.ticket} is in the autopilot (run ${run.id}): take it out of the run, or stop the run, first`);
    }
    const config = loadConfig();
    const picked = body.agent || body.model;
    const suggested =
      rules.ticket && body.ticket && !picked && (body.role === "planner" || body.role === "worker")
        ? suggest({
            role: body.role,
            estimate: await ticketEstimate(project, body.ticket),
            quota: deps.quota(),
            excluded: config.excluded ?? [],
            hasPlan: !!manager.store.getPlan(project.name, body.ticket),
            ...(body.reserve ? { reserve: body.reserve } : {}),
          })
        : undefined;
    const choice = suggested
      ? suggested.choice
      : chooseModel(body.role, config, {
          ...(body.agent ? { agent: body.agent } : {}),
          ...(body.model ? { model: body.model } : {}),
          ...(body.effort ? { effort: body.effort } : {}),
        });
    const second = body.second ? secondChoice(body.role, choice, body.second, body.ticket ? await ticketEstimate(project, body.ticket) : undefined) : undefined;
    const driver = driverFor(choice.agent);
    if (driver.readOnlyNeedsGuard && !rules.writes) requireReadOnlyGuard(project);
    // Checked before the ticket is taken, so a missing login leaves the ticket free on the board.
    if (!body.cwd && driver.signedIn && !(await driver.signedIn())) {
      throw new Error(`${driver.label} is not signed in: on the PC, run ${driver.command(project.path).command} once and sign in, then try again.`);
    }

    let cwd = body.cwd ?? project.path;
    let prompt = body.prompt;
    const id = randomUUID().slice(0, 8);
    if (rules.ticket) {
      if (!body.ticket) throw new Error(`a ${body.role} session needs a ticket number`);
      if (body.role === "worker" && (body.userReview ?? userReviewsByDefault(config.review?.user, (await ticketEstimate(project, body.ticket))?.areas))) {
        userGate.set(id, { waiting: false });
      }
      prompt ??= defaultPrompt(body.role, body.ticket, manager.store.getPlan(project.name, body.ticket), config.review?.auto !== false || userGate.has(id));
    }
    if (rules.worktree && body.ticket && !body.cwd) {
      // The ticket is claimed and its worktree created before the agent starts, so the agent begins inside it.
      // Session name as app/src/kit/session.ts builds it: <agent>-<first 4 chars of the session id>-t<ticket>.
      const ticket = await board.show(project, body.ticket);
      const name = `${driver.sessionPrefix}-${id.slice(0, 4)}-t${body.ticket}`;
      cwd = await board.take(project, body.ticket, name, `feat/${body.ticket}-${slug(ticket.title)}`);
    }

    const ticket = body.ticket;
    const parent = body.parent && manager.get(body.parent) ? body.parent : undefined;
    const info = await manager.start({
      id, project: project.name, role: body.role, cwd, choice,
      ...(ticket ? { ticket } : {}),
      ...(parent ? { parent } : {}),
      ...(body.kitSession ? { kitSession: body.kitSession } : {}),
      ...(body.autopilot ? { autopilot: body.autopilot } : {}),
      ...(body.helps ? { helps: body.helps } : {}),
    });
    const session = manager.require(info.id);
    if (suggested) session.emit({ type: "agent-text", text: `[agflow: ${suggested.line}. ${suggested.reasons.join("; ")}.]\n\n` });
    if (prompt && body.role === "worker" && ticket) {
      driveWorker(session, project, ticket, prompt);
    } else if (second) {
      if (body.role === "planner") duets.beginPlan(session, second, prompt ?? "", body.focus);
      else duets.begin(session, second, prompt ?? "", keepImages(session, body.images));
    } else if (prompt || body.images?.length) {
      void session
        .prompt(prompt ?? "", undefined, keepImages(session, body.images))
        .then(async () => {
          // The planner is read-only, so agflow saves its plan to the ticket.
          let reply = session.lastReply();
          if (body.helps && !reply && answered(manager, session.info.id)) {
            // Antigravity ends its turn when a command is refused, with nothing said: once more, without commands.
            await session.prompt("[agflow: your turn ended without an answer, maybe because a command was refused. Do not run commands: read files with your other tools if you need to, and write your full answer now, in the format asked.]");
            reply = session.lastReply();
          }
          if (rules.savesPlan && ticket && reply) {
            // A planner that says only the user can unblock the ticket wrote no plan to build from: keep the last one.
            await savePlan(project, ticket, reply, !(body.onPlanSaved && needsUser(reply)));
            session.emit({ type: "agent-text", text: `\n\n[agflow: plan saved as a comment on ticket #${ticket}]` });
            if (body.onPlanSaved) {
              body.onPlanSaved(reply);
              // An escalation's planner is done once its plan is on the ticket and with the worker.
              void session.close().catch(() => {});
            } else tellParent(session.info, "plan-saved");
          } else if (body.onPlanSaved) body.onPlanSaved(undefined);
          else if (rules.savesPlan) tellParent(session.info, "turn-end");
          else if (body.onDone) {
            body.onDone(reply || undefined);
            // Its work is on the PR now; the session would only sit idle.
            void session.close().catch(() => {});
          }
        })
        .catch((error: unknown) => {
          session.emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
          body.onPlanSaved?.(undefined);
          body.onDone?.(undefined);
        });
    }
    return info;
  };

  const duets = new Duets({
    manager,
    helper: async (first, choice, prompt, images, onDone) =>
      (
        await startSession({
          project: first.info.project, role: "chat", helps: first.info.id, prompt, onDone,
          agent: choice.agent, model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}),
          ...(images.length ? { images: images.map(({ data }) => ({ data })) } : {}),
        })
      ).id,
    language: () => loadConfig().language ?? "es",
    ticketText: async ({ info }) => {
      if (!info.ticket) return "";
      const project = await requireProject(projects, info.project);
      return board.show(project, info.ticket).then((t) => [`#${t.number} ${t.title}`, t.body ?? ""].join("\n").trim(), () => "");
    },
    savePlan: async (session, plan) => {
      const { project: name, ticket } = session.info;
      if (!ticket) return;
      await savePlan(await requireProject(projects, name), ticket, plan);
      tellParent(session.info, "plan-saved");
    },
  });

  /** A plan goes on the ticket, and agflow keeps it too: boards may not show comments. */
  const savePlan = async (project: Project, ticket: number, plan: string, keep = true) => {
    await board.comment(project, ticket, plan);
    if (keep) manager.store.savePlan(project.name, ticket, plan);
  };

  /** Who gives the second opinion: the user's pick, or the balancer's from the other company when its quota allows. */
  const secondChoice = (role: string, first: ModelChoice, pick: z.infer<typeof PickBody>, estimate?: Estimate): ModelChoice => {
    if (role !== "chat" && role !== "planner") throw new Error("a second opinion is for questions (the read-only conversation) and plans");
    const config = loadConfig();
    const choice = pick.agent || pick.model
      ? chooseModel("chat", config, { ...(pick.agent ? { agent: pick.agent } : {}), ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}) })
      : reviewerFor(first, estimate, deps.quota(), config.excluded ?? [])?.choice;
    if (!choice) throw new Error("no model can give a second opinion now: every quota is in reserve");
    if (choice.model === first.model) throw new Error("pick two different models");
    return choice;
  };

  /** The ticket's estimate: from the ticket itself (it wins: the user may edit it), else from the plan agflow saved. */
  const ticketEstimate = async (project: Project, number: number): Promise<Estimate | undefined> => {
    // The saved plan is local; the board is only asked when there is none (a few seconds on GitHub).
    const planned = parseEstimate(manager.store.getPlan(project.name, number) ?? "");
    if (planned) return planned;
    const body = await board.show(project, number).then((t) => t.body ?? "", () => "");
    return parseEstimate(body);
  };

  app.post("/sessions", async (c) => c.json(await startSession(StartBody.parse(await c.req.json()))));

  /** A GitHub issue stays open until it is published: then the board's summary says which are merged. */
  const isMerged = async (project: Project, ticket: Ticket): Promise<boolean> =>
    DONE_STATES.has(ticket.state) || (await board.summary(project).then((b) => b.ready.includes(ticket.number), () => false));

  /** What a ticket asks for, its plan and its comments: for the user to judge the plan or the finished work. */
  app.get("/projects/:name/tickets/:n", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    const number = z.coerce.number().int().positive().parse(c.req.param("n"));
    const ticket = await board.show(project, number);
    return c.json({ ...ticketDetail(ticket, manager.store.getPlan(project.name, number)), merged: await isMerged(project, ticket) });
  });

  /** The ticket's local site, and its public address when the project has a tunnel for worktrees. */
  app.get("/projects/:name/tickets/:n/site", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    const number = z.coerce.number().int().positive().parse(c.req.param("n"));
    return c.json(await siteInfo(project, number));
  });

  /** Publishes the ticket's site behind the tunnel's password (crew wt publish), or takes it off. */
  for (const what of ["publish", "unpublish"] as const) {
    app.post(`/projects/:name/tickets/:n/${what}`, async (c) => {
      const project = await requireProject(projects, c.req.param("name"));
      const number = z.coerce.number().int().positive().parse(c.req.param("n"));
      await crew(project, ["wt", what, String(number)], 180_000);
      return c.json(await siteInfo(project, number));
    });
  }

  /** Who should plan and build a ticket: the balancer's suggestion from its estimate and the quota left. */
  app.get("/projects/:name/tickets/:n/suggest", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    const number = z.coerce.number().int().positive().parse(c.req.param("n"));
    const estimate = await ticketEstimate(project, number);
    const excluded = loadConfig().excluded ?? [];
    const quota = deps.quota();
    return c.json({
      ticket: number,
      ...(estimate ? { estimate } : {}),
      // Whether the user looks at the PR before the merge, unless changed on the Run confirmation.
      userReview: userReviewsByDefault(loadConfig().review?.user, estimate?.areas),
      planner: suggest({ role: "planner", estimate, quota, excluded }) ?? null,
      worker: suggest({ role: "worker", estimate, quota, excluded, hasPlan: !!manager.store.getPlan(project.name, number) }) ?? null,
    });
  });

  /**
   * Hands a paused (or idle) ticket session to another agent: closes it and opens a new one in the same folder with
   * a summary (plan, git status and diff, its last reply), keeping the ticket's owner name on the board.
   */
  app.post("/sessions/:id/handoff", async (c) => {
    const old = manager.require(c.req.param("id"));
    const body = HandoffBody.parse(await c.req.json());
    const info = old.info;
    if (old.busy) throw new Error(`session ${info.id} is still working; pause or cancel it first`);
    if (!info.ticket) throw new Error("only a ticket session can be handed off");
    const summary = handoffSummary(info, old.lastReply(), manager.store.getPlan(info.project, info.ticket));
    await old.close();
    const kitSession = info.kitSession ?? { agent: driverFor(info.choice.agent).sessionPrefix, id: info.id };
    const next = await startSession({
      project: info.project, role: info.role, ticket: info.ticket, agent: body.agent, model: body.model,
      ...(body.effort ? { effort: body.effort } : {}),
      ...(info.parent ? { parent: info.parent } : {}),
      cwd: info.cwd, kitSession, prompt: summary,
    });
    return c.json(next);
  });

  app.get("/sessions/:id", (c) => {
    const session = manager.get(c.req.param("id"));
    if (!session) return c.json({ error: `no live session ${c.req.param("id")}` }, 404);
    return c.json({ ...session.info, permissions: session.pendingPermissions(), lastSeq: manager.history(session.info.id).at(-1)?.seq ?? 0 });
  });

  app.post("/sessions/:id/prompt", async (c) => {
    const { text, images } = MessageBody.parse(await c.req.json());
    const session = manager.require(c.req.param("id"));
    // A message while two models are on a question stops them: the user comes first.
    if (duets.stop(session.info.id)) await session.settled();
    if (session.busy) throw new Error(`session ${session.info.id} is busy; wait for the turn to end or cancel it`);
    const pictures = keepImages(session, images);
    if (duets.awaitsDecision(session)) duets.decide(session, text, pictures);
    else void session.prompt(text, undefined, pictures).catch(() => {});
    return c.json({ ok: true });
  });

  /** Another round on an answer two models gave: the second reviews it, and the first writes it again if needed. */
  app.post("/sessions/:id/again", (c) => {
    duets.again(manager.require(c.req.param("id")));
    return c.json({ ok: true });
  });

  /** A picture the user sent in the conversation. */
  app.get("/sessions/:id/images/:name", (c) => {
    const image = readImage(c.req.param("id"), c.req.param("name"));
    if (!image) return c.json({ error: "no such image" }, 404);
    return c.body(image.bytes, 200, { "content-type": image.mimeType, "cache-control": "private, max-age=31536000, immutable" });
  });

  app.post("/sessions/:id/cancel", (c) => {
    const session = manager.require(c.req.param("id"));
    if (!duets.stop(session.info.id)) session.cancel();
    return c.json({ ok: true });
  });

  /** Closes the session, so the conversation can be opened in the agent's own app. */
  /** A read-only chat may make changes from now on; the conversation goes on in the same session. */
  app.post("/sessions/:id/allow-changes", async (c) => {
    if (duets.stop(c.req.param("id"))) await manager.require(c.req.param("id")).settled();
    return c.json(await manager.allowChanges(c.req.param("id")));
  });

  /** The open PR of a worker's branch, if any (the panel shows Review PR only then). */
  app.get("/sessions/:id/pr", async (c) => {
    const info = manager.require(c.req.param("id")).info;
    if (info.role !== "worker" || !info.ticket) return c.json({});
    const project = await requireProject(projects, info.project);
    const pr = await openPrOf(info.cwd, projectRepo(project.path));
    return c.json(pr ? { pr } : {});
  });

  /** Review the worker's open PR now, by the model picked (or the other company's, as the balancer suggests). */
  app.post("/sessions/:id/review", async (c) => {
    const session = manager.require(c.req.param("id"));
    const info = session.info;
    const raw: unknown = await c.req.json().catch(() => ({}));
    const pick = ReviewBody.parse(raw);
    if (info.role !== "worker" || !info.ticket) throw new Error("only a worker's PR can be reviewed");
    if (info.state !== "idle") throw new Error("wait until the worker ends its turn");
    const project = await requireProject(projects, info.project);
    const pr = await openPrOf(info.cwd, projectRepo(project.path));
    if (!pr) throw new Error("this ticket's branch has no open PR yet");
    // Asked by hand: a fresh count of rounds.
    reviews.set(info.id, { rounds: 0 });
    await startReview(session, project, info.ticket, pr, {
      ...(pick.agent ? { agent: pick.agent } : {}),
      ...(pick.model ? { model: pick.model } : {}),
      ...(pick.effort ? { effort: pick.effort } : {}),
    });
    return c.json({ ok: true, pr });
  });

  /** The user looked at the PR and approves it: the worker merges and finishes the ticket. */
  app.post("/sessions/:id/accept", async (c) => {
    const session = manager.require(c.req.param("id"));
    const { project, ticket, pr } = await waitingForUser(session);
    // The user's look is done: from here the worker merges and finishes like any other.
    userGate.delete(session.info.id);
    driveWorker(session, project, ticket, mergePrompt(pr, "The user"));
    return c.json({ ok: true });
  });

  /** The user looked at the PR and asks for changes: the worker makes them and the PR waits for the user again. */
  app.post("/sessions/:id/changes", async (c) => {
    const session = manager.require(c.req.param("id"));
    const { text } = PromptBody.parse(await c.req.json());
    const { project, ticket } = await waitingForUser(session);
    userGate.set(session.info.id, { waiting: false });
    driveWorker(session, project, ticket, userFixPrompt(text));
    return c.json({ ok: true });
  });

  const waitingForUser = async (session: Session) => {
    const info = session.info;
    if (!userGate.get(info.id)?.waiting || !info.ticket) throw new Error("this session's PR is not waiting for your review");
    if (info.state !== "idle") throw new Error("wait until the worker ends its turn");
    const project = await requireProject(projects, info.project);
    const pr = await openPrOf(info.cwd, projectRepo(project.path));
    if (!pr) throw new Error("this ticket's branch has no open PR");
    return { project, ticket: info.ticket, pr };
  };

  /** The review settings (config.json "review"). */
  app.get("/config/review", (c) => c.json(loadConfig().review ?? {}));
  app.put("/config/review", async (c) => {
    const body = ReviewConfigBody.parse(await c.req.json());
    const review = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined && v !== ""));
    return c.json(updateConfig({ review: Object.keys(review).length ? review : undefined }).review ?? {});
  });

  /**
   * Starts a ticket session again when it failed before its agent got going (no conversation to resume):
   * a new session in the same worktree, with the ticket it had already taken.
   */
  app.post("/sessions/:id/retry", async (c) => {
    const id = c.req.param("id");
    if (manager.get(id)) throw new Error(`session ${id} is still open`);
    const stored = manager.store.getSession(id);
    if (!stored) throw new Error(`no session ${id}`);
    if (!stored.ticket) throw new Error("only a ticket session can be retried");
    // Tried again already (a second tap): that open session is the answer.
    const again = manager.list().find((s) => s.project === stored.project && s.ticket === stored.ticket && s.role === stored.role && s.createdAt > stored.createdAt && s.state !== "closed" && s.state !== "failed");
    if (again) return c.json(again);
    if (stored.acpSessionId) throw new Error("this session has a conversation: resume it instead");
    if (!existsSync(stored.cwd)) throw new Error(`its folder is gone (${stored.cwd}): the ticket was probably finished`);
    const raw = await c.req.text();
    const body = raw.trim() ? HandoffBody.partial().parse(JSON.parse(raw)) : {};
    const picked = body.agent && body.model ? body : stored.choice;
    const project = await requireProject(projects, stored.project);
    // A worker's worktree is its own; a planner works in the project's main folder and takes nothing.
    const own = stored.cwd !== project.path;
    const next = await startSession({
      project: stored.project, role: stored.role, ticket: stored.ticket,
      agent: picked.agent, model: picked.model,
      ...(picked.effort ? { effort: picked.effort } : {}),
      ...(stored.parent && manager.get(stored.parent) ? { parent: stored.parent } : {}),
      ...(userGate.has(id) ? { userReview: true } : {}),
      ...(own ? { cwd: stored.cwd, kitSession: stored.kitSession ?? { agent: driverFor(stored.choice.agent).sessionPrefix, id: stored.id } } : {}),
    });
    userGate.delete(id);
    return c.json(next);
  });

  /** Reopens a closed session where it was: same conversation, same folder. */
  app.post("/sessions/:id/resume", async (c) => {
    const info = await manager.resume(c.req.param("id"));
    duets.tidy(manager.require(info.id));
    return c.json(info);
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

  const autopilot = new Autopilot({
    show: async (name, n) => board.show(await requireProject(projects, name), n),
    merged: async (name) => (await board.summary(await requireProject(projects, name))).ready,
    hasPlan: (name, n) => !!manager.store.getPlan(name, n),
    estimate: async (name, n) => ticketEstimate(await requireProject(projects, name), n),
    quota: () => deps.quota(),
    plan: async (name, n, reserve, done) =>
      (await startSession({ project: name, role: "planner", ticket: n, autopilot: "plan", reserve, onPlanSaved: done })).id,
    build: async (name, n, opts) => {
      const project = await requireProject(projects, name);
      // A retry goes on in the worktree an earlier worker left (the board still has the ticket taken by it).
      const before = manager
        .list()
        .filter((s) => s.project === name && s.ticket === n && s.role === "worker" && (s.state === "closed" || s.state === "failed"))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((s) => manager.store.getSession(s.id))
        .find((s) => s && s.cwd !== project.path && existsSync(s.cwd));
      const own = before ? { cwd: before.cwd, kitSession: before.kitSession ?? { agent: driverFor(before.choice.agent).sessionPrefix, id: before.id } } : {};
      return (await startSession({ project: name, role: "worker", ticket: n, userReview: opts.userLook, autopilot: opts.run, reserve: opts.reserve, ...own })).id;
    },
    review: async (name, n, id, opts) => {
      const stored = manager.store.getSession(id);
      if (stored?.role !== "worker" || !existsSync(stored.cwd)) return false;
      const project = await requireProject(projects, name);
      const pr = await openPrOf(stored.cwd, projectRepo(project.path));
      if (!pr) return false;
      try {
        // Closed by a restart: the same conversation is reopened, and hears the verdict.
        if ((await manager.resume(id)).state !== "idle") return false;
        reviews.set(id, { rounds: 0 });
        // The restart forgot that the user looks at it before the merge.
        if (opts.userLook && !userGate.has(id)) userGate.set(id, { waiting: false });
        await startReview(manager.require(id), project, n, pr);
        return true;
      } catch (error) {
        console.error(`agflow: could not review #${n} of ${name} again: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    },
    waitsForLook: (id) => !!userGate.get(id)?.waiting,
    accept: async (id) => {
      const session = manager.require(id);
      const { project, ticket, pr } = await waitingForUser(session);
      userGate.delete(id);
      driveWorker(session, project, ticket, mergePrompt(pr, "The user (looking at it after the run)"));
    },
    close: async (id) => {
      await manager.get(id)?.close();
    },
    notify: (notice) => deps.notify?.(notice),
    sync: (name) => {
      void requireProject(projects, name)
        .then((project) => syncFolder(project, manager))
        .catch(() => {});
    },
    save: (run) => manager.store.saveAutopilot(run),
    load: () => manager.store.loadAutopilot<AutopilotRun>(),
  });

  /** The project's autopilot run (running, paused, or done with screens left to look at), or null. */
  app.get("/projects/:name/autopilot", async (c) => {
    const run = autopilot.current((await requireProject(projects, c.req.param("name"))).name);
    if (!run) return c.json(null);
    // A ticket whose session waits for a permission waits for the user, even while it is "building".
    const items = run.items.map((item) => (item.session && manager.get(item.session)?.info.state === "waiting-permission" ? { ...item, asks: true } : item));
    return c.json({ ...run, items });
  });
  /** What a run of these tickets would do: order, open dependencies not picked, cycles. */
  app.post("/projects/:name/autopilot/check", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    return c.json(await autopilot.preflight(project.name, AutopilotCheckBody.parse(await c.req.json()).tickets));
  });
  app.post("/projects/:name/autopilot", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    const body = AutopilotBody.parse(await c.req.json());
    return c.json(await autopilot.start(project.name, body.tickets, { screens: body.screens, reserve: body.reserve }));
  });
  app.post("/autopilot/:id/pause", async (c) => c.json(await autopilot.pause(c.req.param("id"))));
  app.post("/autopilot/:id/stop", async (c) => c.json(await autopilot.stop(c.req.param("id"))));
  app.post("/autopilot/:id/resume", async (c) => {
    const body = z.object({ reserve: Reserve.optional() }).parse(await c.req.json().catch(() => ({})));
    return c.json(await autopilot.resume(c.req.param("id"), body.reserve));
  });
  /** The tickets of the run that need this one (they go with it if it is taken out). */
  app.get("/autopilot/:id/items/:n/dependents", (c) => c.json(autopilot.dependents(c.req.param("id"), Number(c.req.param("n")))));
  app.post("/autopilot/:id/items/:n/remove", async (c) => {
    const body = z.object({ withDependents: z.boolean().optional() }).parse(await c.req.json().catch(() => ({})));
    return c.json(await autopilot.remove(c.req.param("id"), Number(c.req.param("n")), body.withDependents));
  });
  /** Creates the ticket with the changes the user asked for on a merged one. */
  const fixTicket = async (project: Project, of: { ticket: number; title: string }, text: string): Promise<{ fix: number; title: string }> => {
    const es = (loadConfig().language ?? "es") === "es";
    const first = text.split("\n")[0]!.slice(0, 70);
    const title = es ? `Cambios en #${of.ticket}: ${first}` : `Changes to #${of.ticket}: ${first}`;
    const body = es
      ? `${text}\n\nCambios que pidió el usuario después de mirar #${of.ticket} (${of.title}), que ya estaba fusionado.`
      : `${text}\n\nChanges the user asked for after looking at #${of.ticket} (${of.title}), which was already merged.`;
    const fix = Number((await crew(project, ["ticket", "new", "--number", title, body])).trim().split("\n").at(-1));
    if (!Number.isInteger(fix) || fix < 1) throw new Error("the board did not give the new ticket's number");
    return { fix, title };
  };

  /**
   * "Ask for changes" on a merged ticket's page. When it still waits for the user's look, the run that built it
   * builds the changes too, as from its card; otherwise the new ticket waits on the board.
   */
  app.post("/projects/:name/tickets/:n/fix", async (c) => {
    const project = await requireProject(projects, c.req.param("name"));
    const n = z.coerce.number().int().positive().parse(c.req.param("n"));
    const { text } = FixBody.parse(await c.req.json());
    const ticket = await board.show(project, n);
    if (!(await isMerged(project, ticket))) throw new Error(`#${n} is not merged yet: ask its session for the changes`);
    const run = autopilot.current(project.name);
    const waits = run?.items.some((i) => i.ticket === n && i.state === "merged" && i.lookLater && !i.looked);
    const { fix, title } = await fixTicket(project, { ticket: n, title: ticket.title }, text);
    if (run && waits) await autopilot.addFix(run.id, n, fix, title);
    return c.json({ ticket: fix, building: !!waits });
  });

  /** "Ask for changes" on a ticket looked at after the run: a new ticket with the user's words, built by the same run. */
  app.post("/autopilot/:id/items/:n/fix", async (c) => {
    const id = c.req.param("id");
    const n = Number(c.req.param("n"));
    const { text } = FixBody.parse(await c.req.json());
    const run = autopilot.get(id);
    const item = run.items.find((i) => i.ticket === n);
    if (!item || item.state !== "merged" || !item.lookLater || item.looked) throw new Error(`#${n} is not waiting for your look`);
    const project = await requireProject(projects, run.project);
    const { fix, title } = await fixTicket(project, item, text);
    return c.json(await autopilot.addFix(id, n, fix, title));
  });
  for (const action of ["build", "retry", "later", "looked"] as const) {
    app.post(`/autopilot/:id/items/:n/${action}`, async (c) => c.json(await autopilot.act(c.req.param("id"), Number(c.req.param("n")), action)));
  }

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
  /** When GitHub was last asked for new commits and answered; absent when it has not since the service started. */
  checkedAt?: string;
  /** The last time it was asked it did not answer: `behind` may be old. */
  checkFailed?: boolean;
}

/** Each main folder's crew sync: whether one runs now, and how the last one ended (until the next). */
export interface SyncState {
  running: boolean;
  last?: SyncResult & { at: string };
}
const syncs = new Map<string, SyncState>();

/** Last lines of a command's output, without colours, for the panel. */
const tailOf = (text: string, lines = 12) => text.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").slice(-lines).join("\n");

/**
 * Runs `crew sync --json` in the main folder, holding it so no session starts changing files there
 * meanwhile, and one sync per folder at a time. A session that may change files there already stops it.
 */
async function syncFolder(project: Project, manager: SessionManager, opts: { rebuild?: boolean | undefined; allowLoss?: boolean | undefined } = {}): Promise<SyncResult> {
  const state = syncs.get(project.path) ?? { running: false };
  if (state.running) return { ok: false, stop: "busy", pulled: 0, detail: "a sync is already running" };
  let release: () => void;
  try {
    release = manager.hold(project.path, "sync");
  } catch (error) {
    return { ok: false, stop: "busy", pulled: 0, detail: error instanceof Error ? error.message : String(error) };
  }
  state.running = true;
  syncs.set(project.path, state);
  try {
    const result = await new Promise<SyncResult>((done) =>
      execFile(
        ".agflow/crew",
        ["sync", "--json", ...(opts.rebuild ? ["--rebuild"] : []), ...(opts.allowLoss ? ["--allow-data-loss"] : [])],
        { cwd: project.path, encoding: "utf8", timeout: 20 * 60_000, maxBuffer: 16 * 1024 * 1024 },
        (_error, out, err) => {
          const lines = String(out ?? "").trim().split("\n");
          const output = tailOf(`${err ?? ""}\n${lines.slice(0, -1).join("\n")}`);
          try {
            const got = JSON.parse(lines.at(-1) ?? "") as SyncResult;
            if (typeof got.ok === "boolean") return done(got.ok ? got : { ...got, ...(output ? { detail: output } : {}) });
          } catch {
            // No result line: a kit before 2.11, or the command broke.
          }
          done({ ok: false, stop: "kit", pulled: 0, detail: tailOf(`${err ?? ""}\n${out ?? ""}`) });
        },
      ),
    );
    state.last = { ...result, at: new Date().toISOString() };
    // A sync that ended well has just fetched.
    const now = Date.now();
    if (result.ok) fetches.set(project.path, { tried: now, answered: now });
    return result;
  } finally {
    state.running = false;
    release();
  }
}

/** When each main folder last tried to fetch its integration branch, and when that last worked. By itself, once every few minutes is enough. */
const fetches = new Map<string, { tried: number; answered?: number }>();
const FETCH_EVERY = 5 * 60_000;

/** The main folder's branch, changes and how far behind it is. Async: git must not stop the service meanwhile. */
export async function mainFolderState(path: string, check = false): Promise<FolderState> {
  const git = (args: string[], timeout = 5000) =>
    new Promise<string>((done) => execFile("git", ["-C", path, ...args], { encoding: "utf8", timeout }, (_e, out) => done(String(out ?? "").trim())));
  let expected = "develop";
  let remote = "origin";
  try {
    const confPath = kitConf(path);
    const conf = readConfText(confPath, readFileSync(confPath, "utf8"));
    expected = conf["INTEGRATION_BRANCH"]?.trim() || "develop";
    remote = conf["REMOTE"]?.trim() || "origin";
  } catch {
    // No readable conf: keep the defaults.
  }
  const [current, status] = await Promise.all([git(["branch", "--show-current"]), git(["status", "--porcelain"])]);
  const branch = current || (await git(["rev-parse", "--short", "HEAD"]));
  let behind = 0;
  if (branch === expected) {
    if (check || Date.now() - (fetches.get(path)?.tried ?? 0) > FETCH_EVERY) {
      const worked = await new Promise<boolean>((done) => execFile("git", ["-C", path, "fetch", "--quiet", remote, expected], { timeout: 10000 }, (e) => done(!e)));
      const tried = Date.now();
      const answered = worked ? tried : fetches.get(path)?.answered;
      fetches.set(path, { tried, ...(answered ? { answered } : {}) });
    }
    behind = Number.parseInt(await git(["rev-list", "--count", `HEAD..${remote}/${expected}`]), 10) || 0;
  }
  const last = branch === expected ? fetches.get(path) : undefined;
  return {
    branch,
    expected,
    changed: status ? status.split("\n").length : 0,
    behind,
    ...(last?.answered ? { checkedAt: new Date(last.answered).toISOString() } : {}),
    ...(last && last.answered !== last.tried ? { checkFailed: true } : {}),
  };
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

function defaultPrompt(role: Role, ticket: number, plan?: string, reviewed = false): string {
  if (role === "planner") {
    return `Plan ticket #${ticket} with the agflow-plan skill (plan in projects set up before kit 2.3). This session is read-only: do not edit files or the board. ` +
      "Reply with the plan, then end your reply with this estimate block filled in (keep the heading and the YAML keys; " +
      "agflow saves your reply to the ticket and uses the estimate to pick who builds it):\n\n" + ESTIMATE_FORMAT;
  }
  const work = `Work on ticket #${ticket}. agflow already took it and created this worktree; you are inside it. ` +
    (reviewed
      // agflow reviews the PR with another model before the merge (the kit's rule says to merge on green CI).
      ? "Follow AGENTS.md: implement the ticket, run the checks, open the PR and wait for CI. **Do not merge it**, and do not run `ticket done` or `ticket finish`: " +
        "another model reviews the PR first, and agflow tells you when to merge. End your turn once the PR is open and CI is green."
      : "Follow AGENTS.md: implement the ticket, run the checks, and finish the ticket as the rules say.") +
    " Keep the design simple: reuse what the project has, and add a pattern, layer or dependency only for a need the ticket has now; if you add a piece the plan did not have, comment why on the ticket.";
  if (!plan?.trim()) return work;
  // A planner already wrote the plan: the worker follows it instead of planning again (and spending on it twice).
  return `${work}\n\nThe ticket is planned already: the plan below is also on the ticket. Do not plan again; check it against the code you touch and follow it, commenting on the ticket only meaningful changes.\n\n## Plan\n\n${plan.trim()}`;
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

/** The project's GitHub repo (REPO in its conf), or "". */
/** Runs the project's .agflow/crew without stopping the service; throws with the end of its output. */
function crew(project: Project, args: string[], timeout = 15_000): Promise<string> {
  return new Promise((done, fail) =>
    execFile(".agflow/crew", args, { cwd: project.path, encoding: "utf8", timeout, maxBuffer: 4 * 1024 * 1024 }, (error, out, err) => {
      if (!error) return done(String(out));
      const tail = `${err}\n${out}`.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").slice(-6).join("\n");
      fail(new Error(tail || error.message));
    }),
  );
}

export interface SiteInfo {
  url: string | null;
  publicUrl: string | null;
  published: boolean;
}

/** The ticket's local site, and its public address (published or not) when the project set one. */
async function siteInfo(project: Project, ticket: number): Promise<SiteInfo> {
  // A merged ticket's worktree and site are gone: its work is on the main folder's site.
  if (!existsSync(`${project.path}/.worktrees/t${ticket}`)) {
    return { url: (await siteUrl(project, "main")) ?? null, publicUrl: null, published: false };
  }
  const out = await crew(project, ["wt", "url", String(ticket), "--json"]).catch(() => "");
  try {
    const got = JSON.parse(out.trim().split("\n").at(-1) ?? "") as { local?: string; public?: string | null; published?: boolean };
    return { url: got.local ?? null, publicUrl: got.public ?? null, published: !!got.published };
  } catch {
    // A kit before 2.10 has no --json.
    return { url: (await siteUrl(project, ticket)) ?? null, publicUrl: null, published: false };
  }
}

/** Sites already asked for: an address does not change. */
const sites = new Map<string, string | undefined>();

/** The local site of a ticket, or of the main folder (`crew wt url`), when the project's stack has one. */
async function siteUrl(project: Project, ticket: number | "main"): Promise<string | undefined> {
  const key = `${project.path}#${ticket}`;
  if (sites.has(key)) return sites.get(key);
  const url = await new Promise<string | undefined>((done) =>
    execFile(".agflow/crew", ["wt", "url", String(ticket)], { cwd: project.path, encoding: "utf8", timeout: 15_000 }, (error, out) =>
      done(error ? undefined : String(out).trim().split("\n").at(-1)),
    ),
  );
  const site = url && /^https?:\/\//.test(url) ? url : undefined;
  // The main folder may have none until its kit is updated: ask again then.
  if (site || ticket !== "main") sites.set(key, site);
  return site;
}

function projectRepo(path: string): string {
  try {
    const conf = kitConf(path);
    return readConfText(conf, readFileSync(conf, "utf8"))["REPO"]?.trim() ?? "";
  } catch {
    return "";
  }
}

/** What a new agent needs to go on with a ticket another agent started. */
function keepImages(session: Session, images: z.infer<typeof ImagesBody> | undefined) {
  if (images?.length && !session.canSee) throw new Error(`${session.info.choice.agent} cannot read images`);
  return saveImages(session.info.id, images);
}

function handoffSummary(info: SessionInfo, lastReply: string, plan: string | undefined): string {
  const git = (args: string[]) => {
    const run = spawnSync("git", ["-C", info.cwd, ...args], { encoding: "utf8" });
    return (run.stdout || run.stderr || "").trim() || "(nothing)";
  };
  return [
    `You take over ticket #${info.ticket} from another agent (${info.choice.agent} ${info.choice.model}), which stopped: its quota ran out or the user moved the work to you.`,
    "agflow already took the ticket; you are in its worktree, and the board still lists the first agent's session name as owner: that is you now.",
    "Read the ticket (.agflow/crew ticket show " + info.ticket + "), check the work so far, and finish it as AGENTS.md says.",
    "",
    "## Plan", plan?.trim() || "(see the ticket)",
    "",
    "## git status", "```", git(["status", "--short"]), "```",
    "",
    "## git diff --stat", "```", git(["diff", "--stat", "HEAD"]), "```",
    "",
    "## The other agent's last message", lastReply.slice(-4000) || "(none)",
  ].join("\n");
}
