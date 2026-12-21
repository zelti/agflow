// `agflow serve`: the long-running service. Owns the sessions, the history and the quota readings.

import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { socketPath } from "../cli/client.ts";
import { dataDir } from "../shared/paths.ts";
import type { Pool, QuotaSnapshot } from "../shared/types.ts";
import { FlowBoard } from "./board.ts";
import { SessionManager } from "./manager.ts";
import { FileProjectRegistry } from "./projects.ts";
import { AgyQuotaReader, fromClaudeQuotaUpdate } from "./quota.ts";
import { createApp } from "./server.ts";
import { Store } from "./store.ts";

const QUOTA_EVERY_MS = 5 * 60 * 1000;

export async function serve(): Promise<void> {
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  const socket = socketPath();
  if (existsSync(socket)) {
    const alive = await fetch("http://agflow/status", { unix: socket }).then(() => true, () => false);
    if (alive) throw new Error(`agflow is already running (${socket})`);
    rmSync(socket);
  }

  const quota = new Map<Pool, QuotaSnapshot>();
  const store = new Store(join(dataDir(), "agflow.db"));
  const manager = new SessionManager(store, (session, method, params) => {
    if (method !== "quota/status_update") return;
    const snapshot = fromClaudeQuotaUpdate(params);
    if (snapshot) quota.set(snapshot.pool, snapshot);
  });

  const reader = new AgyQuotaReader();
  const readQuota = () =>
    reader.readAgy().then(
      (snapshots) => snapshots.forEach((s) => quota.set(s.pool, s)),
      (error: unknown) => console.error(`agflow: could not read Antigravity quota: ${error instanceof Error ? error.message : error}`),
    );
  void readQuota();
  const timer = setInterval(() => void readQuota(), QUOTA_EVERY_MS);

  const app = createApp({ manager, projects: new FileProjectRegistry(), board: new FlowBoard(), quota: () => [...quota.values()] });
  const server = Bun.serve({ unix: socket, fetch: app.fetch, idleTimeout: 0 });
  chmodSync(socket, 0o600);
  console.log(`agflow is running · socket ${socket}`);

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`agflow: ${signal}, closing sessions…`);
    clearInterval(timer);
    await manager.closeAll();
    await server.stop(true);
    store.close();
    rmSync(socket, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  await new Promise<never>(() => {});
}
