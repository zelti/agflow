// The web app's server: the same API as the CLI socket, under /api, behind a login; plus the built web files.
// Listens on 127.0.0.1 only. Remote access goes through `tailscale serve` (HTTPS, only the user's devices), or
// through the user's own reverse proxy, which talks to a second listener on a Unix socket (config.json "web.hosts").

import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { Hono, type Context, type Next } from "hono";
import { z } from "zod";
import type { Auth, Push } from "../shared/contracts.ts";
import type { Project } from "../shared/types";
import { verifyCsrf } from "./auth.ts";
import { fileRoutes } from "./files.ts";
import { terminalRoutes, type Herdr, type TerminalAccess } from "./terminal.ts";

z.config({ jitless: true });

const COOKIE = "agflow_session";
const LoginBody = z.object({ password: z.string().min(1).max(1024) });
const Subscription = z.object({
  endpoint: z.url().max(2048),
  keys: z.object({ p256dh: z.string().max(256), auth: z.string().max(64) }),
});

export interface WebDeps {
  api: Hono;
  auth: Auth;
  push: Push;
  /** Folder with the built web app (index.html, assets/), or undefined when it has not been built. */
  staticDir: string | undefined;
  /** The phone's terminal over herdr (off until `agflow terminal enable`). */
  terminal?: { access: TerminalAccess; herdr: Herdr };
  /** Finds a project, for the file editor (needs `terminal`: it opens with the same passkey). */
  findProject?: (name: string) => Promise<Project | undefined>;
  /** Set on the listener behind the user's own reverse proxy: the only names it answers to. */
  proxyHosts?: string[];
}

/** Hosts the web app may be reached at: loopback and Tailscale's MagicDNS names. Stops DNS-rebinding attacks. */
function allowedHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return name === "127.0.0.1" || name === "localhost" || name === "::1" || name.endsWith(".ts.net");
}

/** Whether the browser reached us over HTTPS (tailscale serve terminates TLS and forwards plain HTTP). */
function secure(c: Context): boolean {
  const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
  return c.req.header("x-forwarded-proto") === "https" || host.endsWith(".ts.net");
}

function clientKey(c: Context, proxied: boolean): string {
  // A proxy adds the address it saw at the end; anything before it, and Tailscale's header, the client can make up.
  if (proxied) return c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() || "proxy";
  // Behind tailscale serve every request comes from loopback; it identifies the user and device in headers.
  return c.req.header("tailscale-user-login") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
}

function readCookie(c: Context): string | undefined {
  const header = c.req.header("cookie") ?? "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=");
  }
  return undefined;
}

function setCookie(c: Context, value: string, maxAgeSeconds: number): void {
  const flags = [`${COOKIE}=${value}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${maxAgeSeconds}`];
  if (secure(c)) flags.push("Secure");
  c.header("set-cookie", flags.join("; "));
}

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export function createWebApp(deps: WebDeps): Hono {
  const { auth, push, proxyHosts } = deps;
  const app = new Hono();

  app.use("*", async (c, next) => {
    const host = c.req.header("host");
    if (proxyHosts ? !proxyHosts.includes((host ?? "").replace(/:\d+$/, "").toLowerCase()) : !allowedHost(host)) return c.text("unknown host", 421);
    // The proxy may also answer on plain HTTP: the password and the cookie must not travel there.
    if (proxyHosts && !secure(c)) {
      const url = new URL(c.req.url);
      return c.redirect(`https://${host!.replace(/:\d+$/, "")}${url.pathname}${url.search}`, 308);
    }
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(name, value);
  });

  app.onError((error, c) => c.json({ error: error.message }, 400));

  // ── Login ────────────────────────────────────────────────────────────────
  app.get("/api/auth", (c) => {
    const token = readCookie(c);
    const session = token ? auth.check(token) : undefined;
    return c.json({ authenticated: session !== undefined, csrf: session?.csrf, hasPassword: auth.hasPassword() });
  });

  app.post("/api/auth/login", async (c) => {
    const { password } = LoginBody.parse(await c.req.json());
    const result = await auth.login(password, clientKey(c, proxyHosts !== undefined));
    if (!result.ok) {
      const status = result.reason === "locked" ? 429 : result.reason === "no-password" ? 409 : 401;
      if (result.retryAfterSeconds) c.header("retry-after", String(result.retryAfterSeconds));
      return c.json({ error: result.reason, retryAfterSeconds: result.retryAfterSeconds }, status);
    }
    const seconds = Math.max(60, Math.floor((Date.parse(result.expiresAt) - Date.now()) / 1000));
    setCookie(c, result.token, seconds);
    return c.json({ csrf: result.csrf });
  });

  app.post("/api/auth/logout", (c) => {
    const token = readCookie(c);
    if (token) auth.logout(token);
    setCookie(c, "", 0);
    return c.json({ ok: true });
  });

  // ── Everything else under /api needs a session, and a CSRF token on writes ─
  const requireSession = async (c: Context, next: Next) => {
    const token = readCookie(c);
    const session = token ? auth.check(token) : undefined;
    if (!session) return c.json({ error: "login required" }, 401);
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && !verifyCsrf(session.csrf, c.req.header("x-csrf-token") ?? "")) {
      return c.json({ error: "bad CSRF token" }, 403);
    }
    await next();
  };
  app.use("/api/*", requireSession);

  app.get("/api/push/key", async (c) => c.json({ publicKey: await push.publicKey() }));
  app.post("/api/push/subscribe", async (c) => {
    await push.subscribe(Subscription.parse(await c.req.json()));
    return c.json({ ok: true });
  });
  app.post("/api/push/unsubscribe", async (c) => {
    const { endpoint } = z.object({ endpoint: z.string() }).parse(await c.req.json());
    await push.unsubscribe(endpoint);
    return c.json({ ok: true });
  });

  if (deps.terminal) app.route("/api/terminal", terminalRoutes(deps.terminal.access, deps.terminal.herdr, (c) => readCookie(c) ?? ""));
  if (deps.terminal && deps.findProject) app.route("/api/files", fileRoutes(deps.terminal.access, deps.findProject, (c) => readCookie(c) ?? ""));
  app.route("/api", deps.api);

  // ── The built web app; unknown paths get index.html (client-side routes) ──
  app.get("*", (c) => {
    const dir = deps.staticDir;
    if (!dir) return c.text("The web app is not built. Run: pnpm --dir app/web build", 503);
    const path = normalize(decodeURIComponent(new URL(c.req.url).pathname)).replace(/^(\.\.[/\\])+/, "");
    let file = join(dir, path);
    if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory()) file = join(dir, "index.html");
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    // Hashed assets never change; the shell and the service worker must always be fresh.
    const cache = file.includes(`${join(dir, "assets")}/`) ? "public, max-age=31536000, immutable" : "no-cache";
    return new Response(readFileSync(file), { headers: { "content-type": type, "cache-control": cache } });
  });

  return app;
}
