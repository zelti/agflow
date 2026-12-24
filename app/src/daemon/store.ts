// SQLite history: sessions, their ordered events, and permission requests.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { PermissionRequest, SessionEvent, SessionInfo, StoredEvent } from "../shared/types.ts";

interface SessionRow {
  data: string;
}
interface EventRow {
  session_id: string;
  seq: number;
  at: string;
  data: string;
}
interface PermissionRow {
  data: string;
}

export class Store {
  private readonly db: Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true, strict: true });
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("PRAGMA busy_timeout = 5000");
    this.db.run(`CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, state TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL)`);
    this.db.run(`CREATE TABLE IF NOT EXISTS events (
      session_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (session_id, seq))`);
    this.db.run(`CREATE TABLE IF NOT EXISTS permissions (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, resolved INTEGER NOT NULL, data TEXT NOT NULL)`);
    this.db.run(`CREATE TABLE IF NOT EXISTS autopilot (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, data TEXT NOT NULL)`);
    this.db.run(`CREATE TABLE IF NOT EXISTS plans (
      project TEXT NOT NULL, ticket INTEGER NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL,
      PRIMARY KEY (project, ticket))`);
  }

  saveAutopilot(run: { id: string; project: string }): void {
    this.db.query("INSERT OR REPLACE INTO autopilot (id, project, data) VALUES ($id, $project, $data)").run({ id: run.id, project: run.project, data: JSON.stringify(run) });
  }

  /** Runs that are not finished, or finished with screens left to look at (the rest are history). */
  loadAutopilot<T>(): T[] {
    return this.db
      .query<{ data: string }, []>("SELECT data FROM autopilot")
      .all()
      .map((row) => JSON.parse(row.data) as T);
  }

  /** The last plan agflow saved on a ticket (the board may not show comments), with its estimate block. */
  savePlan(project: string, ticket: number, text: string): void {
    this.db
      .query("INSERT OR REPLACE INTO plans (project, ticket, at, text) VALUES ($project, $ticket, $at, $text)")
      .run({ project, ticket, at: new Date().toISOString(), text });
  }

  getPlan(project: string, ticket: number): string | undefined {
    return this.db
      .query<{ text: string }, { project: string; ticket: number }>("SELECT text FROM plans WHERE project = $project AND ticket = $ticket")
      .get({ project, ticket })?.text;
  }

  saveSession(info: SessionInfo): void {
    this.db
      .query("INSERT OR REPLACE INTO sessions (id, project, state, updated_at, data) VALUES ($id, $project, $state, $at, $data)")
      .run({ id: info.id, project: info.project, state: info.state, at: info.updatedAt, data: JSON.stringify(info) });
  }

  getSession(id: string): SessionInfo | undefined {
    const row = this.db.query<SessionRow, { id: string }>("SELECT data FROM sessions WHERE id = $id").get({ id });
    return row ? (JSON.parse(row.data) as SessionInfo) : undefined;
  }

  listSessions(limit = 50): SessionInfo[] {
    return this.db
      .query<SessionRow, { limit: number }>("SELECT data FROM sessions ORDER BY updated_at DESC LIMIT $limit")
      .all({ limit })
      .map((row) => JSON.parse(row.data) as SessionInfo);
  }

  /** Appends an event and returns it with its sequence number. */
  appendEvent(sessionId: string, event: SessionEvent): StoredEvent {
    const at = new Date().toISOString();
    const last = this.db
      .query<{ seq: number | null }, { id: string }>("SELECT MAX(seq) AS seq FROM events WHERE session_id = $id")
      .get({ id: sessionId });
    const seq = (last?.seq ?? 0) + 1;
    this.db
      .query("INSERT INTO events (session_id, seq, at, data) VALUES ($id, $seq, $at, $data)")
      .run({ id: sessionId, seq, at, data: JSON.stringify(event) });
    return { sessionId, seq, at, event };
  }

  events(sessionId: string, afterSeq = 0): StoredEvent[] {
    return this.db
      .query<EventRow, { id: string; after: number }>(
        "SELECT session_id, seq, at, data FROM events WHERE session_id = $id AND seq > $after ORDER BY seq",
      )
      .all({ id: sessionId, after: afterSeq })
      .map((row) => ({ sessionId: row.session_id, seq: row.seq, at: row.at, event: JSON.parse(row.data) as SessionEvent }));
  }

  savePermission(request: PermissionRequest): void {
    this.db
      .query("INSERT OR REPLACE INTO permissions (id, session_id, resolved, data) VALUES ($id, $session, $resolved, $data)")
      .run({ id: request.id, session: request.sessionId, resolved: request.resolvedAt ? 1 : 0, data: JSON.stringify(request) });
  }

  pendingPermissions(): PermissionRequest[] {
    return this.db
      .query<PermissionRow, Record<string, never>>("SELECT data FROM permissions WHERE resolved = 0")
      .all({})
      .map((row) => JSON.parse(row.data) as PermissionRequest);
  }

  close(): void {
    this.db.close();
  }
}
