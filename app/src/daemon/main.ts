// `agflow serve`: the long-running service. Owns the sessions, the history and the quota readings.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { socketPath } from "../cli/client.ts";
import { dataDir } from "../shared/paths.ts";
import type { Pool, QuotaSnapshot } from "../shared/types.ts";
import { FileAuth } from "./auth.ts";
import { FlowBoard } from "./board.ts";
import { SessionManager } from "./manager.ts";
import { FileProjectRegistry } from "./projects.ts";
import { FilePush } from "./push.ts";
import { AgyQuotaReader, fromClaudeQuotaUpdate } from "./quota.ts";
import { createApp } from "./server.ts";
import { Store } from "./store.ts";
import { createWebApp } from "./web.ts";

const QUOTA_EVERY_MS = 5 * 60 * 1000;

export interface ServeOptions {
  /** Port of the web app on 127.0.0.1 (default 7777). */
  port?: number;
  /** Publish the web app on the tailnet with `tailscale serve` (HTTPS, only the user's devices). */
  tailscale?: boolean;
  /**
   * HTTPS port on the tailnet name (default 8443). Not 443: tailscaled binds the port on the machine's
   * tailnet addresses, and a local web server or Docker container publishing 0.0.0.0:443 then can't start.
   */
  tailscalePort?: number;
}

/** The built web app: AGFLOW_WEB, or app/web/dist next to this checkout or binary. */
function webDir(): string | undefined {
  const candidates = [
    process.env.AGFLOW_WEB,
    resolve(import.meta.dir, "..", "..", "web", "dist"),
    resolve(process.execPath, "..", "..", "web", "dist"),
  ];
  return candidates.find((dir) => dir && existsSync(join(dir, "index.html")));
}

export async function serve(options: ServeOptions = {}): Promise<void> {
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  const socket = socketPath();
  if (existsSync(socket)) {
    const alive = await fetch("http://agflow/status", { unix: socket }).then(() => true, () => false);
    if (alive) throw new Error(`agflow is already running (${socket})`);
    rmSync(socket);
  }

  const quota = new Map<Pool, QuotaSnapshot>();
  // Claude's quota only arrives during a Claude session: keep the last reading across restarts.
  const claudeQuotaFile = join(dataDir(), "claude-quota.json");
  const saved = loadClaudeQuota(claudeQuotaFile);
  if (saved) quota.set(saved.pool, saved);
  const store = new Store(join(dataDir(), "agflow.db"));
  const manager = new SessionManager(store, (session, method, params) => {
    if (method !== "quota/status_update") return;
    const snapshot = fromClaudeQuotaUpdate(params);
    if (!snapshot) return;
    quota.set(snapshot.pool, snapshot);
    saveClaudeQuota(claudeQuotaFile, snapshot);
  });

  const reader = new AgyQuotaReader();
  const readQuota = () =>
    reader.readAgy().then(
      (snapshots) => snapshots.forEach((s) => quota.set(s.pool, s)),
      (error: unknown) => console.error(`agflow: could not read Antigravity quota: ${error instanceof Error ? error.message : error}`),
    );
  void readQuota();
  const timer = setInterval(() => void readQuota(), QUOTA_EVERY_MS);

  const auth = new FileAuth();
  const push = new FilePush();
  const app = createApp({ manager, projects: new FileProjectRegistry(), board: new FlowBoard(), quota: () => [...quota.values()] });

  // Only the CLI (same user, socket mode 0600) may set the password; the web cannot.
  app.post("/password", async (c) => {
    const { password } = (await c.req.json()) as { password?: unknown };
    if (typeof password !== "string") throw new Error("missing password");
    await auth.setPassword(password);
    return c.json({ ok: true });
  });

  const server = Bun.serve({ unix: socket, fetch: app.fetch });
  chmodSync(socket, 0o600);
  console.log(`agflow is running · socket ${socket}`);

  const port = options.port ?? 7777;
  const staticDir = webDir();
  const web = Bun.serve({ hostname: "127.0.0.1", port, fetch: createWebApp({ api: app, auth, push, staticDir }).fetch, idleTimeout: 0 });
  console.log(`web app on http://127.0.0.1:${port}${staticDir ? "" : " (not built yet: pnpm --dir app/web build)"}`);
  if (!auth.hasPassword()) console.log("No password yet: the web app stays locked until you run: agflow password");
  if (options.tailscale) publishOnTailnet(port, options.tailscalePort ?? 8443);

  // Phone notifications: a permission waiting for you, a worker or planner that finished or failed.
  manager.subscribe((stored) => {
    const session = manager.get(stored.sessionId)?.info ?? store.getSession(stored.sessionId);
    if (!session) return;
    const where = `${session.project}${session.ticket ? ` #${session.ticket}` : ""}`;
    const url = `/sessions/${session.id}`;
    const event = stored.event;
    let message: { title: string; body: string } | undefined;
    if (event.type === "permission") message = { title: `${where}: permiso pendiente`, body: event.title.slice(0, 120) };
    else if (event.type === "turn-end" && (session.role === "worker" || session.role === "planner")) {
      message = { title: `${where}: ${session.role === "planner" ? "plan listo" : "turno terminado"}`, body: event.stopReason };
    } else if (event.type === "state" && event.state === "failed") message = { title: `${where}: la sesión falló`, body: session.choice.model };
    if (!message) return;
    void push.notify({ ...message, url, tag: session.id }).catch((error: unknown) => {
      console.error(`agflow: push failed: ${error instanceof Error ? error.message : error}`);
    });
  });

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`agflow: ${signal}, closing sessions…`);
    clearInterval(timer);
    await manager.closeAll();
    await server.stop(true);
    await web.stop(true);
    store.close();
    rmSync(socket, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  await new Promise<never>(() => {});
}

function loadClaudeQuota(file: string): QuotaSnapshot | undefined {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Partial<QuotaSnapshot>;
    const ok =
      value.pool === "claude-code" &&
      typeof value.fiveHourRemaining === "number" &&
      typeof value.weeklyRemaining === "number" &&
      typeof value.readAt === "string";
    return ok ? (value as QuotaSnapshot) : undefined;
  } catch {
    return undefined;
  }
}

function saveClaudeQuota(file: string, snapshot: QuotaSnapshot): void {
  try {
    writeFileSync(`${file}.tmp`, JSON.stringify(snapshot), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  } catch (error) {
    console.error(`agflow: could not save Claude's quota reading: ${error instanceof Error ? error.message : error}`);
  }
}

/** `tailscale serve --bg`: HTTPS on the machine's tailnet name, proxied to the local web app. */
function publishOnTailnet(port: number, httpsPort: number): void {
  if (!Bun.which("tailscale")) {
    console.error("agflow: --tailscale needs Tailscale installed and logged in (https://tailscale.com/download/linux)");
    return;
  }
  const result = spawnSync("tailscale", ["serve", "--bg", `--https=${httpsPort}`, `http://127.0.0.1:${port}`], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    console.error(`agflow: tailscale serve failed: ${(result.stderr || result.stdout).trim()}`);
    return;
  }
  console.log((result.stdout || "").trim() || "published on the tailnet with tailscale serve");
}
