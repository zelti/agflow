import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { FileAuth } from "../src/daemon/auth.ts";
import { createWebApp } from "../src/daemon/web.ts";
import type { Push } from "../src/shared/contracts.ts";

const dir = mkdtempSync(join(tmpdir(), "agflow-web-"));
const staticDir = join(dir, "dist");
mkdirSync(join(staticDir, "assets"), { recursive: true });
writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>agflow</title>");
writeFileSync(join(staticDir, "assets", "app-1234.js"), "console.log(1)");

const api = new Hono();
api.get("/status", (c) => c.json({ ok: true }));
api.post("/sessions", (c) => c.json({ started: true }));
const push: Push = {
  publicKey: async () => "KEY",
  subscribe: async () => {},
  unsubscribe: async () => {},
  notify: async () => ({ sent: 0, removed: 0 }),
};

async function setup() {
  const auth = new FileAuth({ filePath: join(dir, `auth-${Math.random()}.json`) });
  await auth.setPassword("correct horse battery");
  return createWebApp({ api, auth, push, staticDir });
}
const req = (path: string, init: RequestInit & { host?: string } = {}) =>
  new Request(`http://127.0.0.1:7777${path}`, { ...init, headers: { host: init.host ?? "127.0.0.1:7777", ...(init.headers as Record<string, string>) } });

async function login(app: Hono) {
  const res = await app.fetch(req("/api/auth/login", { method: "POST", body: JSON.stringify({ password: "correct horse battery" }), headers: { "content-type": "application/json" } }));
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  const { csrf } = (await res.json()) as { csrf: string };
  return { cookie: cookie.split(";")[0]!, csrf };
}

test("the API needs a login; reads need the cookie, writes also the CSRF token", async () => {
  const app = await setup();
  expect((await app.fetch(req("/api/status"))).status).toBe(401);
  const { cookie, csrf } = await login(app);
  expect((await app.fetch(req("/api/status", { headers: { cookie } }))).status).toBe(200);
  expect((await app.fetch(req("/api/sessions", { method: "POST", headers: { cookie } }))).status).toBe(403);
  expect((await app.fetch(req("/api/sessions", { method: "POST", headers: { cookie, "x-csrf-token": "wrong" } }))).status).toBe(403);
  expect((await app.fetch(req("/api/sessions", { method: "POST", headers: { cookie, "x-csrf-token": csrf } }))).status).toBe(200);
  const out = await app.fetch(req("/api/auth/logout", { method: "POST", headers: { cookie } }));
  expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
  expect((await app.fetch(req("/api/status", { headers: { cookie } }))).status).toBe(401);
});

test("a wrong password is refused, and repeated failures lock the client out", async () => {
  const app = await setup();
  const bad = () => app.fetch(req("/api/auth/login", { method: "POST", body: JSON.stringify({ password: "nope" }), headers: { "x-forwarded-for": "100.64.0.9" } }));
  for (let i = 0; i < 4; i++) expect((await bad()).status).toBe(401);
  const locked = await bad();
  expect(locked.status).toBe(429);
  expect(locked.headers.get("retry-after")).toBeTruthy();
});

test("unknown hosts are refused (DNS rebinding) and tailnet names are accepted", async () => {
  const app = await setup();
  expect((await app.fetch(req("/api/auth", { host: "evil.example.com" }))).status).toBe(421);
  const res = await app.fetch(req("/api/auth", { host: "pc.tail1234.ts.net" }));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
});

test("cookies are Secure behind tailscale serve", async () => {
  const app = await setup();
  const res = await app.fetch(req("/api/auth/login", { method: "POST", host: "pc.tail1234.ts.net", body: JSON.stringify({ password: "correct horse battery" }) }));
  expect(res.headers.get("set-cookie")).toContain("Secure");
});

test("static files: hashed assets are immutable, other paths get index.html, no path traversal", async () => {
  const app = await setup();
  const asset = await app.fetch(req("/assets/app-1234.js"));
  expect(asset.headers.get("cache-control")).toContain("immutable");
  const route = await app.fetch(req("/sessions/abc"));
  expect(await route.text()).toContain("<title>agflow</title>");
  const traversal = await app.fetch(req("/../../etc/passwd"));
  expect(await traversal.text()).toContain("<title>agflow</title>");
});
