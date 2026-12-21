import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Auth, LoginResult } from "../shared/contracts";
import { configDir } from "../shared/paths";

z.config({ jitless: true });

const MIN_PASSWORD_LENGTH = 10;
const DEFAULT_IDLE_MINUTES = 30;
const MAX_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

const AuthFileSchema = z.object({
  hash: z.string().min(1),
  updatedAt: z.string().min(1).optional(),
});

interface SessionRecord {
  csrf: string;
  createdAtMs: number;
  lastSeenAtMs: number;
}

interface LockoutRecord {
  failures: number;
  lockedUntilMs: number;
}

export interface FileAuthOptions {
  /** Override auth.json location (defaults to configDir()/auth.json). */
  filePath?: string;
  /** Idle session timeout in minutes (default: 30). */
  idleMinutes?: number;
  /** Injectable clock in epoch milliseconds (default: Date.now). */
  now?: () => number;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}

/** Constant-time CSRF token comparison. */
export function verifyCsrf(expected: string, actual: string): boolean {
  if (!expected || !actual) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

export class FileAuth implements Auth {
  private readonly customFilePath?: string;
  private readonly idleMs: number;
  private readonly now: () => number;
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly lockouts = new Map<string, LockoutRecord>();

  constructor(options: FileAuthOptions = {}) {
    this.customFilePath = options.filePath;
    this.idleMs = (options.idleMinutes ?? DEFAULT_IDLE_MINUTES) * 60 * 1000;
    this.now = options.now ?? (() => Date.now());
  }

  private getFilePath(): string {
    return this.customFilePath ?? join(configDir(), "auth.json");
  }

  private readHashSync(): string | undefined {
    const filePath = this.getFilePath();
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch (err) {
      if (isErrnoException(err) && err.code === "ENOENT") {
        return undefined;
      }
      throw err;
    }
    const parsed = AuthFileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.hash : undefined;
  }

  hasPassword(): boolean {
    return this.readHashSync() !== undefined;
  }

  async setPassword(password: string): Promise<void> {
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    }

    const hash = await Bun.password.hash(password, { algorithm: "argon2id" });
    const filePath = this.getFilePath();
    const dir = dirname(filePath);
    await mkdir(dir, { recursive: true });

    const tmpPath = join(dir, `.auth.${process.pid}.${randomUUID()}.tmp`);
    const body = `${JSON.stringify({ hash, updatedAt: new Date(this.now()).toISOString() }, null, 2)}\n`;
    try {
      await writeFile(tmpPath, body, { encoding: "utf8", mode: 0o600 });
      await chmod(tmpPath, 0o600);
      await rename(tmpPath, filePath);
    } catch (err) {
      await unlink(tmpPath).catch(() => {});
      throw err;
    }

    this.sessions.clear();
  }

  async login(password: string, clientKey: string): Promise<LoginResult> {
    const hash = this.readHashSync();
    if (!hash) {
      return { ok: false, reason: "no-password" };
    }

    const nowMs = this.now();
    const lock = this.lockouts.get(clientKey);
    if (lock) {
      if (lock.lockedUntilMs > nowMs) {
        return {
          ok: false,
          reason: "locked",
          retryAfterSeconds: Math.ceil((lock.lockedUntilMs - nowMs) / 1000),
        };
      }
      if (lock.lockedUntilMs > 0) {
        this.lockouts.delete(clientKey);
      }
    }

    const valid = await Bun.password.verify(password, hash);
    if (!valid) {
      const current = this.lockouts.get(clientKey) ?? { failures: 0, lockedUntilMs: 0 };
      const failures = current.failures + 1;
      if (failures >= MAX_FAILED_ATTEMPTS) {
        const lockedUntilMs = nowMs + LOCKOUT_MS;
        this.lockouts.set(clientKey, { failures, lockedUntilMs });
        return {
          ok: false,
          reason: "locked",
          retryAfterSeconds: Math.ceil(LOCKOUT_MS / 1000),
        };
      }
      this.lockouts.set(clientKey, { failures, lockedUntilMs: 0 });
      return { ok: false, reason: "wrong-password" };
    }

    this.lockouts.delete(clientKey);
    const token = randomToken();
    const csrf = randomToken();
    this.sessions.set(token, { csrf, createdAtMs: nowMs, lastSeenAtMs: nowMs });
    return {
      ok: true,
      token,
      csrf,
      expiresAt: new Date(nowMs + MAX_SESSION_MS).toISOString(),
    };
  }

  check(token: string): { csrf: string } | undefined {
    const session = this.sessions.get(token);
    if (!session) return undefined;

    const nowMs = this.now();
    if (nowMs - session.createdAtMs >= MAX_SESSION_MS || nowMs - session.lastSeenAtMs >= this.idleMs) {
      this.sessions.delete(token);
      return undefined;
    }

    session.lastSeenAtMs = nowMs;
    return { csrf: session.csrf };
  }

  logout(token: string): void {
    this.sessions.delete(token);
  }
}
