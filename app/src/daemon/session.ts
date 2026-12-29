// One agent session: its process, its ACP session, its events and its pending permission requests.

import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { AgentConnection, isObject, str, type Json, type JsonObject } from "./acp.ts";
import { createdTickets, outputOf } from "./created.ts";
import { driverFor, type AgentDriver } from "./agents/index.ts";
import { gateWithGuard } from "./gate.ts";
import { DEFAULT_WORKER_ALLOW, loadConfig } from "./config.ts";
import type { SentImage } from "./images.ts";
import type { Store } from "./store.ts";
import { AGENTS } from "../shared/agents.ts";
import { policy } from "../shared/roles.ts";
import {
  type ModelChoice,
  type PermissionOption,
  type PermissionRequest,
  type Role,
  type SessionEvent,
  type SessionInfo,
  type SessionState,
  type StoredEvent,
} from "../shared/types.ts";

export interface SessionSpec {
  /** Daemon id; generated when missing. Given when it must be known before start (ticket session names). */
  id?: string;
  project: string;
  role: Role;
  cwd: string;
  choice: ModelChoice;
  ticket?: number;
  parent?: string;
  kitSession?: { agent: string; id: string };
  autopilot?: string;
  helps?: string;
  /** A session reopened after it closed keeps when it began. */
  createdAt?: string;
}

export interface SessionHooks {
  /** Every stored event, for live followers. */
  onEvent(event: StoredEvent): void;
  /** Agent notifications other than session/update (e.g. Claude's quota/status_update). */
  onAgentNotification(session: Session, method: string, params: JsonObject): void;
  /** The session reached a final state. */
  onClosed(session: Session): void;
}

interface Waiting {
  request: PermissionRequest;
  resolve: (optionId: string | undefined) => void;
}

/** Read-only chats: the agent learns how the user lets it make changes, so it does not send them elsewhere. */
const NOTE_CHAT =
  "[agflow: this conversation is read-only for now: do not change files or run commands that change anything. " +
  "If the user wants something done, describe the change; the user can tap \"Allow changes\" (\"Permitir cambios\" in Spanish) in " +
  "this same conversation, and you then go on with it here on your own. Do not tell them to open another session.]";
const NOTE_NOW_FREE =
  "[agflow: the user allowed changes in this conversation. From now on you may edit files and run commands in " +
  "this folder (the project's main folder); risky actions still ask the user. Read-only no longer applies.]";

/** The agflow command, as the agent should type it: the service's own binary when compiled. */
const AGFLOW = basename(process.execPath) === "agflow" ? process.execPath : "agflow";

/** agflow commands a coordinator runs without a permission card: start a planner or worker, list things. */
export function agflowLaunch(command: string): boolean {
  const match = /^(\S+)\s+(plan|run|suggest|tickets|sessions|status)(\s[^;&|<>`$()\\]*)?$/.exec(command.trim());
  return !!match && (match[1] === "agflow" || match[1] === AGFLOW || match[1]?.endsWith("/agflow") === true);
}

/**
 * The words of one shell command where every character stands for itself: plain ones, and quoted text ('…', or "…"
 * without $, `, \\ or !). Undefined for anything else, a line break outside quotes included: that is another command.
 */
export function plainWords(command: string): string[] | undefined {
  const words: string[] = [];
  let rest = command;
  while (rest) {
    const word = /^(?:[\w./=:,@+-]|'[^']*'|"[^"$`\\!]*")+/.exec(rest)?.[0];
    if (!word) return undefined;
    words.push(word.replace(/'([^']*)'|"([^"]*)"/g, (_, a?: string, b?: string) => a ?? b ?? ""));
    const gap = /^(?:[ \t]+|$)/.exec(rest.slice(word.length));
    if (!gap) return undefined;
    rest = rest.slice(word.length + gap[0].length);
  }
  return words;
}

/**
 * Whether a worker's command matches one of the allow rules (config.json "allow.worker"; see
 * DEFAULT_WORKER_ALLOW). `root` is the project's main folder, `ticket` the worker's ticket. Shell
 * operators, a second line, globs, text the shell would expand and options that run another program never pass.
 */
export function kitStep(command: string, root: string, ticket: number, rules: readonly string[] = DEFAULT_WORKER_ALLOW): boolean {
  const words = plainWords(command.trim());
  if (!words) return false;
  if (words.some((w) => /^--?(exec|toolexec)\b/.test(w))) return false;
  const fits = (rule: string, word: string | undefined): boolean => {
    if (word === undefined) return false;
    if (rule === "{crew}") return word === `${root}/.agflow/crew` || word === ".agflow/crew";
    if (rule === "{n}") return word === String(ticket);
    if (rule === "{num}") return /^\d+$/.test(word);
    return rule === word;
  };
  return rules.some((line) => {
    const rule = line.trim().split(/\s+/);
    const rest = rule.at(-1) === "*";
    if (rest) rule.pop();
    if (rest ? words.length < rule.length : words.length !== rule.length) return false;
    return rule.every((r, k) => fits(r, words[k]));
  });
}

/** The worker allow rules from config.json, or the defaults; none when the file cannot be read (then everything asks). */
function workerRules(): readonly string[] {
  try {
    return loadConfig().allow?.worker ?? DEFAULT_WORKER_ALLOW;
  } catch {
    return [];
  }
}

function coordinatorNote(info: SessionInfo): string {
  const me = `${info.choice.agent} ${info.choice.model}`;
  const others = Object.values(AGENTS)
    .flatMap((agent) => agent.models.map((m) => `${agent.kind} ${m.id}`))
    .join(", ");
  return [
    `[agflow: you are the coordinator of project ${info.project}, in its main folder, talking to the user in the agflow panel.`,
    "Use the agflow-coordinate skill (coordinate in projects set up before kit 2.3). Keep the main folder up to date: when it has no local changes, run git pull --ff-only at the start and after a PR is merged.",
    "For each request the user brings, follow this flow and ask before every step:",
    '1. If the request has several parts, show the user how you would split it, as the skill says, and wait for their yes. Create each ticket with .agflow/crew ticket new --number "<title>" "<body>" (What / Where / Done when), give the user the numbers. Do not ask whether to plan them: under your message the panel shows a button to plan each one, where the user picks the model, and one to end this session. The next steps are for each ticket, when the user asks for them here.',
    `2. To plan one, run: ${AGFLOW} plan ${info.project} <n>. It starts a planner session (the model agflow suggests for planning) and returns at once; agflow tells you here when the plan is saved on the ticket. Then read it (.agflow/crew ticket show <n>), summarize it in a few lines and ask who should build it.`,
    `3. Run ${AGFLOW} suggest ${info.project} <n>: it says which agent and model should build it, from the plan's estimate and the quota left in each pool, and why. Offer that first, in plain words, then the alternatives: you yourself (${me}), or another model: ${others}. Then run: ${AGFLOW} run ${info.project} <n> --agent <${Object.keys(AGENTS).join("|")}> --model <id> (plus --effort <level> when the suggestion has one). A worker builds it in its own worktree and opens a PR; agflow tells you here when its turn ends, and you tell the user what happened (PR, question, failure, or a pause because the quota ran out).`,
    "Never plan or run without the user's yes, and do not write the code yourself: building always goes through a worker and a PR. The user may also skip steps (e.g. run without a plan).",
    "Write to the user in the project's language.]",
  ].join("\n");
}

/** A note for the agent before the first prompt of a conversation, by role. */
const FIRST_NOTE: Partial<Record<Role, (info: SessionInfo) => string>> = {
  chat: () => NOTE_CHAT,
  coordinator: coordinatorNote,
};

/**
 * The state changes a session may make. Anything else is a bug: setState throws instead of leaving the session
 * in a state the panel cannot explain. "starting" again from "idle" is the restart that allows changes.
 */
const TRANSITIONS: Record<SessionState, readonly SessionState[]> = {
  starting: ["idle", "closed", "failed"],
  idle: ["running", "waiting-permission", "starting", "closed", "failed"],
  running: ["idle", "waiting-permission", "closed", "failed"],
  "waiting-permission": ["running", "idle", "closed", "failed"],
  closed: [],
  failed: [],
};

const OPTION_KINDS = new Set<PermissionOption["kind"]>(["allow_once", "allow_always", "reject_once", "reject_always"]);

export class Session {
  readonly info: SessionInfo;
  private connection?: AgentConnection;
  private readonly waiting = new Map<string, Waiting>();
  private turn?: Promise<void>;
  /** The commands still running, by tool call. */
  private readonly commands = new Map<string, string>();
  private closing = false;
  /** While session/load replays the conversation: those updates are already in the history. */
  private replaying = false;
  /** The agent can reopen a session with session/load (from initialize). */
  private canLoad = false;
  /** The agent reads images in a prompt (from initialize). */
  canSee = false;
  /** A note for the agent, sent before the next prompt's text and not shown to the user. */
  private note?: string;
  /** agflow messages for the agent that arrived while it was busy, sent when its turn ends. */
  private readonly notices: { text: string; shown: SessionEvent }[] = [];

  constructor(
    spec: SessionSpec,
    private readonly store: Store,
    private readonly hooks: SessionHooks,
  ) {
    const now = new Date().toISOString();
    const { id = randomUUID().slice(0, 8), createdAt = now, ...rest } = spec;
    this.info = { id, ...rest, state: "starting", createdAt, updatedAt: now };
    this.store.saveSession(this.info);
  }

  get readOnly(): boolean {
    return !policy(this.info.role).writes;
  }

  private get driver(): AgentDriver {
    return driverFor(this.info.choice.agent);
  }

  get busy(): boolean {
    return this.turn !== undefined;
  }

  /** Resolves when no turn is running. */
  async settled(): Promise<void> {
    await this.turn;
  }

  pendingPermissions(): PermissionRequest[] {
    return [...this.waiting.values()].map((w) => w.request);
  }

  /** Starts the agent, opens the ACP session and applies the mode and model for the role. */
  /** Starts the agent: a new conversation, or `load`, the ACP session of one that closed, reopened where it was. */
  async start(load?: string): Promise<void> {
    try {
      await this.launch(load);
      this.setState("idle");
    } catch (error) {
      this.emit({ type: "error", message: `could not ${load ? "reopen" : "start"} ${this.info.choice.agent}: ${message(error)}` });
      await this.close("failed");
      throw error;
    }
  }

  /**
   * Lets a read-only chat make changes, keeping the conversation: the read-only limit is in the agent's
   * environment (AGFLOW_READ_ONLY), so the agent restarts without it and reopens the same ACP session.
   */
  async allowChanges(): Promise<void> {
    const next = policy(this.info.role).allowChangesAs;
    if (!next) throw new Error(`a ${this.info.role} session cannot be allowed to make changes`);
    if (this.turn || this.info.state !== "idle") throw new Error("wait until the agent finishes its turn");
    const sessionId = this.info.acpSessionId;
    if (!sessionId) throw new Error(`session ${this.info.id} is not running`);
    if (!this.canLoad) throw new Error(`${this.info.choice.agent} cannot reopen a conversation (no session/load)`);
    const old = this.connection;
    this.connection = undefined; // its exit is expected: onExit ignores a connection that is not the current one
    this.setState("starting");
    if (old?.alive && this.driver.closeBeforeReload) {
      await Promise.race([old.request("session/close", { sessionId }).catch(() => null), new Promise((r) => setTimeout(r, 3000))]);
    }
    await old?.close();
    this.info.role = next;
    this.note = NOTE_NOW_FREE;
    try {
      await this.launch(sessionId);
    } catch (error) {
      this.emit({ type: "error", message: `could not reopen the conversation with changes allowed: ${message(error)}` });
      await this.close("failed");
      throw error;
    }
    this.emit({ type: "role", role: next });
    this.setState("idle");
  }

  /** Spawns the agent and opens a new ACP session, or reopens `load` with session/load. */
  private async launch(load?: string): Promise<void> {
    const driver = this.driver;
    const { command, args } = driver.command(this.info.cwd);
    if (driver.signedIn && !(await driver.signedIn())) {
      throw new Error(`${driver.label} is not signed in: on the PC, run ${command} once and sign in, then try again.`);
    }
    const connection: AgentConnection = new AgentConnection({
      command,
      args,
      cwd: this.info.cwd,
      env: {
        AF_SESSION_ID: this.info.kitSession?.id ?? this.info.id,
        ...(this.info.kitSession ? { AF_AGENT: this.info.kitSession.agent } : {}),
        ...(this.readOnly ? { AGFLOW_READ_ONLY: "1" } : {}),
      },
      onRequest: (method, params) => this.onAgentRequest(method, params),
      onNotification: (method, params) => this.onAgentNotification(method, params),
      onExit: (code, signal, stderr) => {
        if (this.connection === connection) this.onExit(code, signal, stderr);
      },
    });
    this.connection = connection;
    const init = await connection.request("initialize", {
      protocolVersion: 1,
      // No fs or terminal capabilities: each agent uses its own tools, its own sandbox and its own hooks.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const capabilities = isObject(init) && isObject(init.agentCapabilities) ? init.agentCapabilities : {};
    this.canLoad = capabilities.loadSession === true;
    this.canSee = isObject(capabilities.promptCapabilities) && capabilities.promptCapabilities.image === true;
    let created: Json;
    let sessionId: string | undefined;
    if (load) {
      this.replaying = true;
      try {
        created = await connection.request("session/load", { sessionId: load, cwd: this.info.cwd, mcpServers: [] });
      } finally {
        this.replaying = false;
      }
      sessionId = load;
    } else {
      created = await connection.request("session/new", { cwd: this.info.cwd, mcpServers: [] });
      sessionId = isObject(created) ? str(created.sessionId) : undefined;
    }
    if (!sessionId) throw new Error("session/new returned no sessionId");
    this.info.acpSessionId = sessionId;
    await connection.request("session/set_mode", { sessionId, modeId: driver.modeFor(!this.readOnly) });
    await driver.applyModel(connection, sessionId, created, this.info.choice);
  }

  /**
   * A message from agflow to the agent (a session it started ended its turn, for example). Sent now when the
   * agent is idle, or when its turn ends. `shown` is what the timeline shows in place of the prompt text.
   */
  notify(text: string, shown: SessionEvent): void {
    if (this.busy || this.info.state !== "idle") return void this.notices.push({ text, shown });
    this.prompt(text, shown).catch(() => {});
  }

  /** Sends a prompt. Resolves when the turn ends. One turn at a time. `shown` replaces the stored user event. */
  prompt(text: string, shown?: SessionEvent, images: SentImage[] = []): Promise<void> {
    const connection = this.connection;
    const sessionId = this.info.acpSessionId;
    if (!connection?.alive || !sessionId) return Promise.reject(new Error(`session ${this.info.id} is not running`));
    if (this.turn) return Promise.reject(new Error(`session ${this.info.id} is busy; wait for the turn to end or cancel it`));
    const first = !this.store.events(this.info.id).some((e) => e.event.type === "turn-end");
    this.emit(shown ?? { type: "user", text, ...(images.length ? { images: images.map((i) => i.name) } : {}) });
    this.setState("running");
    const firstNote = FIRST_NOTE[this.info.role];
    if (first && firstNote && !this.info.helps) this.note ??= firstNote(this.info);
    const sent = [this.note, text].filter(Boolean).join("\n\n");
    this.note = undefined;
    this.turn = connection
      .request("session/prompt", {
        sessionId,
        prompt: [...(sent ? [{ type: "text", text: sent }] : []), ...images.map(({ mimeType, data }) => ({ type: "image", mimeType, data }))],
      })
      .then((result) => {
        const stopReason = isObject(result) ? (str(result.stopReason) ?? "end_turn") : "end_turn";
        this.emit({ type: "turn-end", stopReason });
        if (connection.alive) this.setState("idle");
      })
      .catch((error: unknown) => {
        this.emit({ type: "error", message: message(error) });
        if (connection.alive) this.setState("idle");
      })
      .finally(() => {
        this.turn = undefined;
        const next = this.notices.shift();
        if (next && this.connection?.alive && this.info.state === "idle") this.prompt(next.text, next.shown).catch(() => {});
      });
    return this.turn;
  }

  /** The agent's text since the last user prompt. */
  lastReply(): string {
    const events = this.store.events(this.info.id).map((e) => e.event);
    return textOf(events.slice(events.findLastIndex((e) => e.type === "user" || (e.type === "duet" && e.what === "final")) + 1));
  }

  /** Asks the agent to stop the current turn. Pending permission requests are cancelled. */
  cancel(): void {
    const sessionId = this.info.acpSessionId;
    if (!sessionId || !this.connection?.alive) return;
    for (const id of [...this.waiting.keys()]) this.resolvePermission(id, undefined);
    this.connection.notify("session/cancel", { sessionId });
  }

  /** Answers a pending permission request with one of its options, or cancels it with undefined. */
  resolvePermission(requestId: string, optionId: string | undefined): void {
    const waiting = this.waiting.get(requestId);
    if (!waiting) throw new Error(`no pending permission request ${requestId} in session ${this.info.id}`);
    if (optionId !== undefined && !waiting.request.options.some((o) => o.optionId === optionId)) {
      throw new Error(`request ${requestId} has no option ${optionId}`);
    }
    this.waiting.delete(requestId);
    const outcome = optionId ?? "cancelled";
    waiting.request.resolvedAt = new Date().toISOString();
    waiting.request.outcome = outcome;
    this.store.savePermission(waiting.request);
    this.emit({ type: "permission-resolved", requestId, outcome });
    waiting.resolve(optionId);
    if (this.waiting.size === 0 && this.info.state === "waiting-permission") this.setState(this.turn ? "running" : "idle");
  }

  /** Ends the session and stops the agent process group. */
  async close(finalState: Extract<SessionState, "closed" | "failed"> = "closed"): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    for (const id of [...this.waiting.keys()]) this.resolvePermission(id, undefined);
    const connection = this.connection;
    const sessionId = this.info.acpSessionId;
    if (connection?.alive && sessionId) {
      await Promise.race([
        connection.request("session/close", { sessionId }).catch(() => null),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
    await connection?.close();
    if (this.info.state !== "closed" && this.info.state !== "failed") {
      this.setState(finalState);
      this.hooks.onClosed(this);
    }
  }

  private async onAgentRequest(method: string, params: JsonObject): Promise<Json> {
    if (method === "session/request_permission") return this.onPermission(params);
    throw new Error(`unsupported client method ${method}`);
  }

  private async onPermission(params: JsonObject): Promise<Json> {
    const toolCall = isObject(params.toolCall) ? params.toolCall : {};
    const rawInput = isObject(toolCall.rawInput) ? toolCall.rawInput : {};
    const title = str(toolCall.title) ?? "permission request";
    const kind = str(toolCall.kind);
    const command = str(rawInput.command) ?? str(rawInput.CommandLine);
    const options = parseOptions(params.options);
    const pick = (kinds: PermissionOption["kind"][]) => options.find((o) => kinds.includes(o.kind))?.optionId;

    if (this.readOnly) {
      const decision = await gateWithGuard(kind, command, this.info.cwd);
      if (decision === "reject") {
        // Claude may hand in its answer (a plan, a review) as the plan to approve instead of writing it: it is still
        // its reply, and refusing the step ends the turn.
        const plan = kind === "switch_mode" ? str(rawInput.plan)?.trim() : undefined;
        if (!plan) this.emit({ type: "error", message: `read-only session: refused "${title}"` });
        else if (!this.lastReply().includes(plan)) this.emit({ type: "agent-text", text: `\n\n${plan}` });
        const reject = pick(["reject_once", "reject_always"]);
        return reject ? selected(reject) : cancelled();
      }
      if (decision === "allow") {
        const allow = pick(["allow_once"]);
        if (allow) return selected(allow);
      }
      // A second opinion runs out of sight: nobody would see its card, and it can answer without the command.
      if (this.info.helps) {
        const reject = pick(["reject_once", "reject_always"]);
        return reject ? selected(reject) : cancelled();
      }
    }

    // A worker's own kit steps on its ticket (tests, rebuild, smoke, check): no card. See kitStep.
    const asked = command ?? (kind === "execute" ? title : undefined);
    if (this.info.role === "worker" && this.info.ticket && asked) {
      const root = this.info.cwd.replace(/\/\.worktrees\/t\d+\/?$/, "");
      if (root !== this.info.cwd && kitStep(asked, root, this.info.ticket, workerRules())) {
        const allow = pick(["allow_once"]);
        if (allow) return selected(allow);
      }
    }

    // The coordinator starts planner and worker sessions after asking the user in the conversation.
    if (policy(this.info.role).launchesSessions && kind === "execute" && command && agflowLaunch(command)) {
      const allow = pick(["allow_once"]);
      if (allow) return selected(allow);
    }

    const request: PermissionRequest = {
      id: randomUUID().slice(0, 8),
      sessionId: this.info.id,
      title: command && !title.includes(command) ? `${title}: ${command}` : title,
      ...(kind ? { kind } : {}),
      options,
      createdAt: new Date().toISOString(),
    };
    this.store.savePermission(request);
    // Never answered by a timeout: it waits for the user, and is cancelled only by cancel() or close().
    const answer = new Promise<string | undefined>((resolve) => this.waiting.set(request.id, { request, resolve }));
    this.emit({ type: "permission", requestId: request.id, title: request.title });
    this.setState("waiting-permission");
    const optionId = await answer;
    return optionId ? selected(optionId) : cancelled();
  }

  private onAgentNotification(method: string, params: JsonObject): void {
    if (method !== "session/update") {
      this.hooks.onAgentNotification(this, method, params);
      return;
    }
    if (this.replaying) return;
    const update = isObject(params.update) ? params.update : {};
    const content = isObject(update.content) ? update.content : {};
    switch (str(update.sessionUpdate)) {
      case "agent_message_chunk": {
        const text = str(content.text);
        if (text) this.emit({ type: "agent-text", text });
        break;
      }
      case "agent_thought_chunk": {
        const text = str(content.text);
        if (text) this.emit({ type: "agent-thought", text });
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        const toolCallId = str(update.toolCallId);
        if (!toolCallId) break;
        const title = str(update.title) ?? "";
        const kind = str(update.kind);
        const status = str(update.status);
        this.noteCreated(toolCallId, update, status);
        // Updates without a title or status carry only output; skip them to keep the history short.
        if (!title && !status) break;
        this.emit({ type: "tool", toolCallId, title, ...(kind ? { kind } : {}), ...(status ? { status } : {}) });
        break;
      }
      default:
        break;
    }
  }

  /** Remembers each command until it ends (Claude Code does not repeat it then) and tells which tickets it created. */
  private noteCreated(toolCallId: string, update: JsonObject, status: string | undefined): void {
    const input = isObject(update.rawInput) ? update.rawInput : {};
    const command = str(input.command) ?? str(input.CommandLine);
    if (command) this.commands.set(toolCallId, command);
    if (status !== "completed" && status !== "failed") return;
    const ran = this.commands.get(toolCallId);
    this.commands.delete(toolCallId);
    if (!ran || status === "failed") return;
    for (const created of createdTickets(ran, outputOf(update.rawOutput))) this.emit({ type: "ticket-created", ...created });
  }

  private onExit(code: number | null, signal: string | null, stderr: string): void {
    for (const id of [...this.waiting.keys()]) this.resolvePermission(id, undefined);
    if (this.closing || this.info.state === "closed" || this.info.state === "failed") return;
    const tail = stderr.trim().split("\n").slice(-5).join("\n");
    this.emit({ type: "error", message: `agent exited (code ${code}, signal ${signal})${tail ? `\n${tail}` : ""}` });
    this.setState("failed");
    this.hooks.onClosed(this);
  }

  private setState(state: SessionState): void {
    if (this.info.state === state) return;
    if (!TRANSITIONS[this.info.state].includes(state)) {
      throw new Error(`session ${this.info.id}: cannot go from ${this.info.state} to ${state}`);
    }
    this.info.state = state;
    this.info.updatedAt = new Date().toISOString();
    this.store.saveSession(this.info);
    this.emit({ type: "state", state });
  }

  emit(event: SessionEvent): void {
    this.hooks.onEvent(this.store.appendEvent(this.info.id, event));
  }
}

/** What the agent says in these events. */
export function textOf(events: SessionEvent[]): string {
  const tools = new Set<string>();
  return events
    .map((event) => {
      if (event.type === "agent-text") return event.text;
      // What it says before and after a tool call are separate messages (a call's later updates split nothing).
      if (event.type !== "tool" || tools.has(event.toolCallId)) return "";
      tools.add(event.toolCallId);
      return "\n\n";
    })
    .join("")
    .trim();
}

function parseOptions(value: Json | undefined): PermissionOption[] {
  if (!Array.isArray(value)) return [];
  const options: PermissionOption[] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    const optionId = str(item.optionId);
    const kind = str(item.kind);
    if (!optionId || !kind || !OPTION_KINDS.has(kind as PermissionOption["kind"])) continue;
    options.push({ optionId, name: str(item.name) ?? optionId, kind: kind as PermissionOption["kind"] });
  }
  return options;
}

const selected = (optionId: string): Json => ({ outcome: { outcome: "selected", optionId } });
const cancelled = (): Json => ({ outcome: { outcome: "cancelled" } });

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
