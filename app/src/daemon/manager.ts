// Owns every live session. At most one session that may change files per folder (main checkout or ticket
// worktree): two such agents in one folder would step on each other's files. Read-only sessions (questions,
// plans) take no lock, so they can run beside a coordinator or a free conversation.

import { existsSync, realpathSync } from "node:fs";
import type { JsonObject } from "./acp.ts";
import { Session, type SessionSpec } from "./session.ts";
import type { Store } from "./store.ts";
import { Bus } from "./bus.ts";
import { policy } from "../shared/roles.ts";
import { type PermissionRequest, type SessionInfo, type StoredEvent } from "../shared/types.ts";

export type EventListener = (event: StoredEvent) => void;
export type AgentNotificationListener = (session: SessionInfo, method: string, params: JsonObject) => void;

/** A folder lock held by the daemon itself, not a session. */
const JOB = "job:";

export class SessionManager {
  private readonly live = new Map<string, Session>();
  /** folder → session id. */
  private readonly locks = new Map<string, string>();

  constructor(
    readonly store: Store,
    private readonly onAgentNotification: AgentNotificationListener = () => {},
    readonly bus: Bus = new Bus(),
  ) {
    // Sessions that were live when the daemon stopped cannot be resumed by this process: mark them closed.
    for (const info of store.listSessions(1000)) {
      if (info.state !== "closed" && info.state !== "failed") {
        info.state = "closed";
        info.updatedAt = new Date().toISOString();
        store.saveSession(info);
      }
    }
    for (const request of store.pendingPermissions()) {
      request.resolvedAt = new Date().toISOString();
      request.outcome = "cancelled";
      store.savePermission(request);
    }
  }

  /** Starts a session. Fails if it may change files and another such session already works in the same folder. */
  async start(spec: SessionSpec): Promise<SessionInfo> {
    const folder = realpathSync(spec.cwd);
    const writes = policy(spec.role).writes;
    if (writes) this.checkFree(folder);
    const session = new Session({ ...spec, cwd: folder }, this.store, {
      onEvent: (event) => this.broadcast(event),
      onAgentNotification: (s, method, params) => this.onAgentNotification(s.info, method, params),
      onClosed: (s) => this.forget(s),
    });
    this.live.set(session.info.id, session);
    if (writes) this.locks.set(folder, session.info.id);
    try {
      await session.start();
    } catch (error) {
      this.forget(session);
      throw error;
    }
    return session.info;
  }

  /**
   * Reopens a closed session where it was (the agent's session/load): after a restart, or a release by mistake.
   * Its history stays; the agent gets its own conversation back.
   */
  async resume(id: string): Promise<SessionInfo> {
    const live = this.live.get(id);
    if (live) return live.info;
    const stored = this.store.getSession(id);
    if (!stored) throw new Error(`no session ${id}`);
    if (!stored.acpSessionId) throw new Error(`session ${id} never got a conversation to reopen`);
    if (!existsSync(stored.cwd)) throw new Error(`its folder is gone (${stored.cwd}): the ticket was probably finished`);
    const writes = policy(stored.role).writes;
    if (writes) this.checkFree(stored.cwd);
    const session = new Session(
      {
        id: stored.id, project: stored.project, role: stored.role, cwd: stored.cwd, choice: stored.choice, createdAt: stored.createdAt,
        ...(stored.ticket ? { ticket: stored.ticket } : {}),
        ...(stored.parent && this.live.has(stored.parent) ? { parent: stored.parent } : {}),
        ...(stored.kitSession ? { kitSession: stored.kitSession } : {}),
        ...(stored.autopilot ? { autopilot: stored.autopilot } : {}),
        ...(stored.helps ? { helps: stored.helps } : {}),
      },
      this.store,
      {
        onEvent: (event) => this.broadcast(event),
        onAgentNotification: (s, method, params) => this.onAgentNotification(s.info, method, params),
        onClosed: (s) => this.forget(s),
      },
    );
    this.live.set(id, session);
    if (writes) this.locks.set(stored.cwd, id);
    try {
      await session.start(stored.acpSessionId);
    } catch (error) {
      this.forget(session);
      throw error;
    }
    return session.info;
  }

  /** Lets a read-only chat make changes: it takes its folder's lock first. */
  async allowChanges(id: string): Promise<SessionInfo> {
    const session = this.require(id);
    const folder = session.info.cwd;
    this.checkFree(folder);
    this.locks.set(folder, id);
    try {
      await session.allowChanges();
    } catch (error) {
      if (this.locks.get(folder) === id && !policy(session.info.role).writes) this.locks.delete(folder);
      throw error;
    }
    return session.info;
  }

  /**
   * Holds a folder for a job of the daemon itself (crew sync): no session can take it meanwhile.
   * Throws as a session would when one may already change files there. Returns the release.
   */
  hold(folder: string, job: string): () => void {
    this.checkFree(folder);
    const key = `${JOB}${job}`;
    this.locks.set(folder, key);
    return () => {
      if (this.locks.get(folder) === key) this.locks.delete(folder);
    };
  }

  private checkFree(folder: string): void {
    const holder = this.locks.get(folder);
    if (!holder) return;
    if (holder.startsWith(JOB)) throw new Error(`agflow is busy in ${folder} (${holder.slice(JOB.length)}); try again in a moment`);
    const info = this.live.get(holder)?.info ?? this.store.getSession(holder);
    const what = info ? ` (${info.role}, ${info.choice.agent})` : "";
    throw new Error(`session ${holder}${what} may already change files in ${folder}; close it first`);
  }

  get(id: string): Session | undefined {
    return this.live.get(id);
  }

  require(id: string): Session {
    const session = this.live.get(id);
    if (!session) {
      const stored = this.store.getSession(id);
      throw new Error(stored ? `session ${id} is ${stored.state}` : `no session ${id}`);
    }
    return session;
  }

  /** Live sessions first, then recent finished ones. */
  /** The sessions running now. */
  liveSessions(): Session[] {
    return [...this.live.values()];
  }

  list(): SessionInfo[] {
    const live = [...this.live.values()].map((s) => s.info);
    const ids = new Set(live.map((s) => s.id));
    return [...live, ...this.store.listSessions(30).filter((s) => !ids.has(s.id))];
  }

  pendingPermissions(): PermissionRequest[] {
    return [...this.live.values()].flatMap((s) => s.pendingPermissions());
  }

  /** Finds the live session that owns a permission request. */
  resolvePermission(requestId: string, optionId: string | undefined): void {
    for (const session of this.live.values()) {
      if (session.pendingPermissions().some((r) => r.id === requestId)) {
        session.resolvePermission(requestId, optionId);
        return;
      }
    }
    throw new Error(`no pending permission request ${requestId}`);
  }

  history(sessionId: string, afterSeq = 0): StoredEvent[] {
    return this.store.events(sessionId, afterSeq);
  }

  /** Every stored event of every session (the bus's "session.event"). */
  subscribe(listener: EventListener): () => void {
    return this.bus.on("session.event", listener);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.live.values()].map((s) => s.close()));
  }

  private forget(session: Session): void {
    this.live.delete(session.info.id);
    for (const [folder, id] of this.locks) if (id === session.info.id) this.locks.delete(folder);
  }

  private broadcast(event: StoredEvent): void {
    this.bus.emit("session.event", event);
  }
}
