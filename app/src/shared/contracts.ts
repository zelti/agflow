// Interfaces of the daemon modules that are built separately.
// Antigravity builds ProjectRegistry, QuotaReader and Board; Claude builds the rest.

import type { Project, QuotaSnapshot } from "./types.ts";

/**
 * Known projects. The list is explicit: the user registers each folder once.
 * Stored in the agflow config folder (see paths.ts), never inside the projects.
 */
export interface ProjectRegistry {
  list(): Promise<Project[]>;
  get(name: string): Promise<Project | undefined>;
  /**
   * Adds a project. `path` may be any folder inside the main checkout or one of its worktrees;
   * it is resolved to the main checkout. Fails if there is no .agflow.conf there.
   * `name` defaults to the folder's base name and must be unique.
   */
  add(path: string, name?: string): Promise<Project>;
  remove(name: string): Promise<void>;
}

/** Reads quota. Claude Code's quota arrives as ACP events instead, see fromClaudeQuotaUpdate. */
export interface QuotaReader {
  /** Runs `agy usage --json` (free, ~4 s) and returns the agy:gemini and agy:claude pools. */
  readAgy(): Promise<QuotaSnapshot[]>;
}

/** A ticket as the board returns it. */
export interface Ticket {
  number: number;
  title: string;
  state: string;
  body?: string;
}

/**
 * Wrapper over the project's `.agflow/crew ticket …` commands.
 * Calls for one project run one at a time (a per-project queue), because boards are not safe to edit concurrently.
 */
export interface Board {
  available(project: Project): Promise<Ticket[]>;
  show(project: Project, ticket: number): Promise<Ticket>;
  /**
   * Claims the ticket for `session` (the agent session name, see app/src/kit/session.ts) and creates its
   * worktree on `branch` (e.g. feat/12-short-description). Returns the worktree's absolute path.
   */
  take(project: Project, ticket: number, session: string, branch: string): Promise<string>;
  release(project: Project, ticket: number): Promise<void>;
  comment(project: Project, ticket: number, text: string): Promise<void>;
  /** Blocked tickets and those merged into the integration branch, not yet published. */
  summary(project: Project): Promise<{ blocked: number[]; ready: number[] }>;
}

// ── Stage 2: built by Antigravity ────────────────────────────────────────────

/** Result of a login attempt. */
export type LoginResult =
  | { ok: true; token: string; csrf: string; expiresAt: string }
  | { ok: false; reason: "no-password" | "wrong-password" | "locked"; retryAfterSeconds?: number };

/**
 * Login for the web app. One user, one password (there are no user names).
 * - The password hash (argon2id via Bun.password) lives in configDir()/auth.json, mode 0600.
 * - Sessions are random 32-byte tokens kept in memory (a daemon restart logs everyone out), each with its CSRF token.
 * - A session ends after `idleMinutes` without use (default 30) and after 7 days in any case.
 * - Lockout: 5 failed attempts from one client key → locked for 15 minutes; failures are counted per key.
 */
export interface Auth {
  hasPassword(): boolean;
  /** Sets or replaces the password (min 10 characters) and ends every session. */
  setPassword(password: string): Promise<void>;
  /** `clientKey` identifies the client for the lockout (its IP, or "local"). */
  login(password: string, clientKey: string): Promise<LoginResult>;
  /** Returns the session's CSRF token if the token is valid, and refreshes its idle timer; undefined otherwise. */
  check(token: string): { csrf: string } | undefined;
  logout(token: string): void;
}

/** A browser's Web Push subscription, as PushSubscription.toJSON() gives it. */
export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * Web Push without third-party libraries: VAPID (RFC 8292, ES256 JWT) and aes128gcm payload encryption (RFC 8291),
 * with WebCrypto. Keys and subscriptions live in configDir()/push.json, mode 0600.
 */
export interface Push {
  /** The VAPID public key (base64url, uncompressed P-256 point) the browser needs to subscribe. Created on first use. */
  publicKey(): Promise<string>;
  subscribe(subscription: PushSubscriptionJson): Promise<void>;
  unsubscribe(endpoint: string): Promise<void>;
  /**
   * Sends to every subscription. Subscriptions the push service reports gone (404/410) are removed.
   * The payload is JSON the service worker shows: keep it short and without code or secrets (it leaves the machine,
   * encrypted, through the browser vendor's push service).
   */
  notify(payload: { title: string; body: string; url?: string; tag?: string }): Promise<{ sent: number; removed: number }>;
}
