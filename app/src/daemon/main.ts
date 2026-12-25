// `agflow serve`: the long-running service. Owns the sessions, the history and the quota readings.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { socketPath } from "../cli/client.ts";
import { dataDir } from "../shared/paths.ts";
import { policy } from "../shared/roles.ts";
import { planInReview } from "./duet.ts";
import { POOLS, type Pool, type QuotaSnapshot } from "../shared/types.ts";
import { allDrivers, driverFor } from "./agents/index.ts";
import { Bus } from "./bus.ts";
import { loadConfig } from "./config.ts";
import { DEFAULT_BRAKE, watchRuns } from "./watch.ts";
import { FileAuth } from "./auth.ts";
import { FlowBoard } from "./board.ts";
import { SessionManager } from "./manager.ts";
import { FileProjectRegistry } from "./projects.ts";
import { FilePush } from "./push.ts";
import type { AutopilotNotice } from "../shared/autopilot.ts";
import { createApp } from "./server.ts";
import { Store } from "./store.ts";
import { createWebApp } from "./web.ts";
import { Herdr, TerminalAccess } from "./terminal.ts";

const QUOTA_EVERY_MS = 5 * 60 * 1000;

// Started by hand over SSH, the agents would inherit SSH_*: agy then keeps its login in a file
// apart from the gnome-keyring one, and the two log each other out every hour (canal 049).
for (const name of ["SSH_CLIENT", "SSH_CONNECTION", "SSH_TTY"]) delete process.env[name];

/** Phone notification texts, in config.json's "language". */
const PUSH_TEXT = {
  es: {
    permission: "permiso pendiente",
    planReady: "plan listo",
    planDecision: "el plan espera una decisión tuya",
    yourReview: "listo para que lo revises",
    turnEnded: "turno terminado",
    pausedQuota: "sin cuota, en pausa",
    pausedBrake: "freno de seguridad, en pausa",
    failed: "la sesión falló",
    signedOut: "{agent} perdió la sesión",
    signedOutBody: "En la PC, corre agy una vez e inicia sesión.",
    pilotNeedsYou: "#{n} te necesita",
    pilotLook: "#{n} espera que veas sus pantallas",
    pilotApprove: "#{n} está planificado y espera tu OK",
    pilotQuota: "piloto en pausa por cuota",
    pilotDone: "piloto terminado: {merged} de {total} listos",
    pilotToLook: "{n} para revisar",
  },
  en: {
    permission: "permission waiting",
    planReady: "plan ready",
    planDecision: "the plan waits for your decision",
    yourReview: "ready for your review",
    turnEnded: "turn ended",
    pausedQuota: "out of quota, paused",
    pausedBrake: "safety brake, paused",
    failed: "the session failed",
    signedOut: "{agent} is signed out",
    signedOutBody: "On the PC, run agy once and sign in.",
    pilotNeedsYou: "#{n} needs you",
    pilotLook: "#{n} waits for you to look at its screens",
    pilotApprove: "#{n} is planned and waits for your OK",
    pilotQuota: "autopilot paused for quota",
    pilotDone: "autopilot done: {merged} of {total} done",
    pilotToLook: "{n} to look at",
  },
} as const;

/** An autopilot notice as a push message, in the panel's language. */
export function pilotPush(notice: AutopilotNotice, say: (typeof PUSH_TEXT)[keyof typeof PUSH_TEXT]): { title: string; body: string; url: string; tag: string } {
  const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ""));
  const url = `/projects/${encodeURIComponent(notice.project)}`;
  const tag = `autopilot-${notice.run}`;
  const head = `${notice.project}: `;
  if (notice.kind === "paused-quota") {
    return { title: head + say.pilotQuota, body: notice.pools.map((p) => `${p.pool} ${Math.round(p.left * 100)}%`).join(", "), url, tag };
  }
  if (notice.kind === "done") {
    return { title: head + fill(say.pilotDone, notice), body: notice.toLook ? fill(say.pilotToLook, { n: notice.toLook }) : "", url, tag };
  }
  const text = notice.kind === "look" ? say.pilotLook : notice.kind === "approve" ? say.pilotApprove : say.pilotNeedsYou;
  return { title: head + fill(text, { n: notice.ticket }), body: notice.title, url, tag };
}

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
  // Quota an agent pushes only arrives during one of its sessions (Claude's): keep the last readings across restarts.
  const pushedQuotaFile = join(dataDir(), "pushed-quota.json");
  for (const snapshot of loadPushedQuota(pushedQuotaFile, join(dataDir(), "claude-quota.json"))) quota.set(snapshot.pool, snapshot);
  const store = new Store(join(dataDir(), "agflow.db"));
  const bus = new Bus();
  const manager = new SessionManager(
    store,
    (session, method, params) => {
      const snapshot = driverFor(session.choice.agent).quotaFromNotification?.(method, params);
      if (!snapshot) return;
      quota.set(snapshot.pool, snapshot);
      savePushedQuota(pushedQuotaFile, [...quota.values()].filter((s) => isPushed(s.pool)));
      bus.emit("quota.updated", snapshot);
    },
    bus,
  );
  // Pools whose agent pushes its quota (no readQuota to poll).
  const isPushed = (pool: Pool) => allDrivers().some((d) => !d.readQuota && d.pools.includes(pool));

  const readQuota = () =>
    Promise.all(
      allDrivers().map((driver) =>
        driver.readQuota?.().then(
          (snapshots) =>
            snapshots.forEach((s) => {
              quota.set(s.pool, s);
              bus.emit("quota.updated", s);
            }),
          (error: unknown) => console.error(`agflow: could not read ${driver.label} quota: ${error instanceof Error ? error.message : error}`),
        ),
      ),
    ).then(checkSignIns);
  // Agents whose login stopped working: shown in the panel, and one phone notification when it happens.
  const signedOut = new Set<string>();
  const checkSignIns = async () => {
    for (const driver of allDrivers()) {
      if (!driver.signedIn) continue;
      const ok = await driver.signedIn().catch(() => true);
      if (ok) signedOut.delete(driver.label);
      else if (!signedOut.has(driver.label)) {
        signedOut.add(driver.label);
        const say = PUSH_TEXT[pushLanguage];
        void push.notify({ title: say.signedOut.replace("{agent}", driver.label), body: say.signedOutBody, url: "/", tag: `signin-${driver.kind}` }).catch(() => {});
      }
    }
  };
  // Pause a run when its pool runs out or the safety brake trips (config.json "brake" overrides the defaults).
  let brake = DEFAULT_BRAKE;
  let pushLanguage: keyof typeof PUSH_TEXT = "es";
  let proxyHosts: string[] = [];
  try {
    const config = loadConfig();
    brake = { ...DEFAULT_BRAKE, ...config.brake };
    pushLanguage = config.language ?? "es";
    proxyHosts = config.web?.hosts ?? [];
  } catch (error) {
    console.error(`agflow: ${error instanceof Error ? error.message : error}; using the default safety brake`);
  }
  watchRuns(manager, bus, () => [...quota.values()], brake);
  const timer = setInterval(() => void readQuota(), QUOTA_EVERY_MS);

  const auth = new FileAuth();
  const push = new FilePush();
  // First reading once the push service exists (checkSignIns may notify).
  void readQuota();
  const projects = new FileProjectRegistry();
  const app = createApp({
    manager,
    projects,
    board: new FlowBoard(),
    quota: () => [...quota.values()],
    signedOut: () => [...signedOut],
    notify: (notice) => void push.notify(pilotPush(notice, PUSH_TEXT[pushLanguage])).catch(() => {}),
  });

  // Only the CLI (same user, socket mode 0600) may set the password; the web cannot.
  app.post("/password", async (c) => {
    const { password } = (await c.req.json()) as { password?: unknown };
    if (typeof password !== "string") throw new Error("missing password");
    await auth.setPassword(password);
    return c.json({ ok: true });
  });

  // The phone's terminal: only the CLI turns it on, and opens the window to register a phone's passkey.
  const terminal = { access: new TerminalAccess(), herdr: new Herdr() };
  app.post("/terminal/enable", (c) => c.json(terminal.access.enable()));
  app.post("/terminal/disable", async (c) => {
    const { forget } = (await c.req.json().catch(() => ({}))) as { forget?: unknown };
    terminal.access.disable(forget === true);
    return c.json({ ok: true });
  });
  app.get("/terminal/status", (c) => c.json(terminal.access.status()));

  const server = Bun.serve({ unix: socket, fetch: app.fetch });
  chmodSync(socket, 0o600);
  console.log(`agflow is running · socket ${socket}`);

  const port = options.port ?? 7777;
  const staticDir = webDir();
  const webDeps = { api: app, auth, push, staticDir, terminal, findProject: (name: string) => projects.get(name) };
  const web = Bun.serve({ hostname: "127.0.0.1", port, fetch: createWebApp(webDeps).fetch, idleTimeout: 0 });
  console.log(`web app on http://127.0.0.1:${port}${staticDir ? "" : " (not built yet: pnpm --dir app/web build)"}`);
  // The user's reverse proxy gets its own folder to share: the CLI socket next to it needs no password.
  const proxyDir = join(dataDir(), "web");
  const proxySocket = join(proxyDir, "web.sock");
  rmSync(proxySocket, { force: true });
  let proxyWeb: { stop(force?: boolean): Promise<void> } | undefined;
  if (proxyHosts.length) {
    mkdirSync(proxyDir, { recursive: true, mode: 0o700 });
    const proxyApp = createWebApp({ ...webDeps, proxyHosts });
    proxyWeb = Bun.serve({
      unix: proxySocket,
      fetch(request, server) {
        // No idleTimeout option on a Unix socket: without this, a request that takes 10 seconds is cut.
        server.timeout(request, 0);
        return proxyApp.fetch(request);
      },
    });
    chmodSync(proxySocket, 0o600);
    console.log(`web app for ${proxyHosts.join(", ")} on socket ${proxySocket}`);
  }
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
    const say = PUSH_TEXT[pushLanguage];
    if (event.type === "permission") message = { title: `${where}: ${say.permission}`, body: event.title.slice(0, 120) };
    else if (event.type === "duet") {
      if (event.what === "saved") message = { title: `${where}: ${say.planReady}`, body: session.choice.model };
      else if (event.what === "decide") message = { title: `${where}: ${say.planDecision}`, body: session.choice.model };
    } else if (event.type === "turn-end" && policy(session.role).reportsTurnEnd && !planInReview(store.events(session.id))) {
      message = { title: `${where}: ${policy(session.role).savesPlan ? say.planReady : say.turnEnded}`, body: event.stopReason };
    } else if (event.type === "your-review") {
      message = { title: `${where}: ${say.yourReview}`, body: event.site ?? event.pr };
    } else if (event.type === "paused") {
      message = { title: `${where}: ${event.reason === "quota" ? say.pausedQuota : say.pausedBrake}`, body: event.detail };
    } else if (event.type === "state" && event.state === "failed") message = { title: `${where}: ${say.failed}`, body: session.choice.model };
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
    await proxyWeb?.stop(true);
    rmSync(proxySocket, { force: true });
    store.close();
    rmSync(socket, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  await new Promise<never>(() => {});
}

function isSnapshot(value: unknown): value is QuotaSnapshot {
  const v = value as Partial<QuotaSnapshot> | null;
  return (
    typeof v === "object" && v !== null &&
    POOLS.includes(v.pool as Pool) &&
    typeof v.fiveHourRemaining === "number" &&
    typeof v.weeklyRemaining === "number" &&
    typeof v.readAt === "string"
  );
}

/** The last pushed readings; `legacy` is the single Claude reading older versions kept. */
function loadPushedQuota(file: string, legacy: string): QuotaSnapshot[] {
  for (const path of [file, legacy]) {
    try {
      const value: unknown = JSON.parse(readFileSync(path, "utf8"));
      const list = Array.isArray(value) ? value : [value];
      return list.filter(isSnapshot);
    } catch {
      // missing or unreadable: try the next file
    }
  }
  return [];
}

function savePushedQuota(file: string, snapshots: QuotaSnapshot[]): void {
  try {
    writeFileSync(`${file}.tmp`, JSON.stringify(snapshots), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  } catch (error) {
    console.error(`agflow: could not save the quota readings: ${error instanceof Error ? error.message : error}`);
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
